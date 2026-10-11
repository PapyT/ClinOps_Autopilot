"""Authenticated hospital-scoped ingress. Durable receipt precedes processing.

Email/SMS/voice/Telegram adapters accept the documented normalised envelope
from n8n or a provider gateway. WhatsApp accepts Meta's native webhook.
No arbitrary URL is fetched by this endpoint; media is stored for explicit
staff review until a gateway has uploaded it through the private upload API.
"""

import hashlib
import hmac
import json
import os
from uuid import UUID, uuid4
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from database.client import supabase
from portal.security import one
from portal.models import Upload

router = APIRouter(prefix="/api/v2/inbound", tags=["Hospital integrations"])


class Envelope(BaseModel):
    source_id: str = Field(min_length=1, max_length=200)
    sender: str = Field(min_length=1, max_length=200)
    body: str = Field(default="", max_length=20000)
    media: list[dict] = Field(default_factory=list, max_length=5)


def configuration(integration_id):
    cfg = one("clinops_integrations", id=integration_id, enabled=True)
    if not cfg or not one("clinops_hospitals", id=cfg["hospital_id"], active=True):
        raise HTTPException(404, "Integration unavailable")
    secret = os.getenv(cfg["secret_env"])
    if not secret:
        raise HTTPException(503, "Integration is not configured")
    return cfg, secret


@router.get("/{integration_id}")
def verify(integration_id: UUID, request: Request):
    cfg, secret = configuration(integration_id)
    p = request.query_params
    if (
        cfg["provider"] == "whatsapp"
        and p.get("hub.mode") == "subscribe"
        and hmac.compare_digest(p.get("hub.verify_token", ""), secret)
    ):
        return Response(p.get("hub.challenge", ""), media_type="text/plain")
    raise HTTPException(403, "Verification failed")


def capture(cfg, envelope):
    # Archive every received report, including repetitions and media metadata.
    record = {
        "hospital_id": cfg["hospital_id"],
        "integration_id": cfg["id"],
        "source_id": envelope.source_id,
        "sender": envelope.sender,
        "body": envelope.body,
        "media": envelope.media,
    }
    try:
        supabase.table("clinops_unmatched").insert(record).execute()
    except Exception as e:
        if getattr(e, "code", None) == "23505":
            return {"received": True, "duplicate": True}
        raise HTTPException(503, "Receipt could not be persisted. Retry this event.")
    return {"received": True, "queued": True}


def gateway_auth(integration_id, authorization):
    cfg, secret = configuration(integration_id)
    if not hmac.compare_digest(authorization, "Bearer " + secret):
        raise HTTPException(403, "Invalid integration credentials")
    return cfg


@router.post("/{integration_id}/uploads")
def gateway_upload(integration_id: UUID, body: Upload, request: Request):
    cfg = gateway_auth(integration_id, request.headers.get("authorization", ""))
    from portal.api import BUCKET

    aid = str(uuid4())
    path = f"{cfg['hospital_id']}/integration/{cfg['id']}/{aid}"
    signed = supabase.storage.from_(BUCKET).create_signed_upload_url(path)
    supabase.table("clinops_attachments").insert(
        {
            "id": aid,
            "hospital_id": cfg["hospital_id"],
            "integration_id": cfg["id"],
            "uploaded_by": None,
            "storage_path": path,
            **body.model_dump(),
        }
    ).execute()
    return {
        "id": aid,
        "path": path,
        "token": signed["token"],
        "supabase_url": os.environ["SUPABASE_URL"],
    }


@router.post("/{integration_id}")
async def inbound(integration_id: UUID, request: Request):
    # The limit also protects oversized JSON before decoding.
    from starlette.concurrency import run_in_threadpool

    cfg, secret = await run_in_threadpool(configuration, integration_id)
    raw = b""
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > 256 * 1024:
            raise HTTPException(413, "Event is too large")
    if cfg["provider"] == "whatsapp":
        signature = request.headers.get("x-hub-signature-256", "")
        app_secret = os.getenv(cfg["secret_env"] + "_APP_SECRET")
        if not app_secret:
            raise HTTPException(503, "WhatsApp app secret is not configured")
        expected = (
            "sha256=" + hmac.new(app_secret.encode(), raw, hashlib.sha256).hexdigest()
        )
        if not hmac.compare_digest(signature, expected):
            raise HTTPException(403, "Invalid signature")
    elif not hmac.compare_digest(
        request.headers.get("authorization", ""), "Bearer " + secret
    ):
        raise HTTPException(403, "Invalid integration credentials")
    # All sync DB calls run outside the event loop.
    from starlette.concurrency import run_in_threadpool

    try:
        payload = json.loads(raw)
    except ValueError:
        raise HTTPException(422, "Invalid JSON")
    if not isinstance(payload, dict):
        raise HTTPException(422, "Expected an event object")
    envelopes = []
    if cfg["provider"] == "whatsapp":
        for entry in payload.get("entry", []):
            for change in entry.get("changes", []):
                value = change.get("value", {})
                if (
                    cfg["account_identifier"]
                    and value.get("metadata", {}).get("phone_number_id")
                    != cfg["account_identifier"]
                ):
                    raise HTTPException(403, "Wrong WhatsApp account")
                for m in value.get("messages", []):
                    kind = m.get("type", "text")
                    part = m.get(kind, {})
                    text = part.get("body") or part.get("caption") or ""
                    media = (
                        []
                        if kind == "text"
                        else [
                            {
                                "type": kind,
                                "provider_media_id": part.get("id"),
                                "note": "Retrieve through the hospital provider account; no public patient media URL is stored.",
                            }
                        ]
                    )
                    envelopes.append(
                        Envelope(
                            source_id=m["id"], sender=m["from"], body=text, media=media
                        )
                    )
    else:
        try:
            envelopes = [Envelope.model_validate(payload)]
        except ValueError:
            raise HTTPException(422, "Invalid report envelope")
    results = []
    for envelope in envelopes:
        results.append(await run_in_threadpool(capture, cfg, envelope))
    return {"received": True, "events": results}
