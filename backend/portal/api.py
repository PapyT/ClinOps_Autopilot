import hashlib
import json
import logging
import os
import secrets
from datetime import datetime, timezone
from pathlib import PurePath
from uuid import UUID, uuid4
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from supabase import create_client
from database.client import supabase
from portal.models import (
    Account,
    Decision,
    HospitalInput,
    IntegrationInput,
    Login,
    Report,
    TrialInput,
    Upload,
)
from portal.security import (
    Identity,
    admin,
    case_access,
    identity,
    limited,
    one,
    public_hospital,
    ready,
    staff,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v2", tags=["Hospital platform"])
BUCKET = "clinops-private"


@router.get("/health")
def health():
    return {"status": "running", "version": 3}


@router.get("/hospital/{code}")
def hospital_entry(code: str, request: Request):
    limited(request, "entry", 30)
    h = one("clinops_hospitals", entry_code=code.strip().upper(), active=True)
    if not h:
        raise HTTPException(
            404,
            "Hospital code not recognised. Check the code provided by your care team.",
        )
    return public_hospital(h)


@router.post("/login")
def login(body: Login, request: Request):
    limited(request, "login", 10, 300)
    h = one("clinops_hospitals", id=body.hospital_id, active=True)
    # Hospital-scoped login aliases avoid requiring an email from every participant.
    m = one(
        "clinops_memberships",
        hospital_id=body.hospital_id,
        login_name=body.identifier.strip().lower(),
        active=True,
    )
    email = body.identifier.strip().lower()
    if m:
        try:
            email = supabase.auth.admin.get_user_by_id(m["user_id"]).user.email
        except Exception:
            email = "invalid@invalid.example"
    try:
        client = create_client(
            os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"]
        )
        session = client.auth.sign_in_with_password(
            {"email": email, "password": body.password}
        ).session
        membership = (
            one(
                "clinops_memberships",
                hospital_id=body.hospital_id,
                user_id=session.user.id,
                active=True,
            )
            if session
            else None
        )
        if not h or not membership:
            if session:
                client.auth.sign_out()
            raise ValueError("Invalid account")
        return {
            "access_token": session.access_token,
            "refresh_token": session.refresh_token,
        }
    except Exception:
        raise HTTPException(401, "Sign-in details are incorrect for this hospital")


@router.get("/me")
def me(user: Identity = Depends(identity)):
    return {
        "hospital": public_hospital(user.hospital),
        "membership": user.membership,
        "participant": user.participant,
    }


class PasswordInput(BaseModel):
    password: str = Field(min_length=12, max_length=200)


@router.post("/password")
def change_password(body: PasswordInput, user: Identity = Depends(identity)):
    supabase.auth.admin.update_user_by_id(user.user_id, {"password": body.password})
    supabase.table("clinops_memberships").update({"must_change_password": False}).eq(
        "id", user.member_id
    ).eq("hospital_id", user.hospital_id).execute()
    return {"success": True}


@router.get("/cases")
def cases(
    page: int = 1,
    state: str | None = None,
    priority: str | None = None,
    user: Identity = Depends(ready),
):
    if page < 1 or page > 10000:
        raise HTTPException(422, "Invalid page")
    q = (
        supabase.table("clinops_cases")
        .select(
            "*,clinops_participants(participant_code),clinops_trials(name)",
            count="exact",
        )
        .eq("hospital_id", user.hospital_id)
    )
    if user.role == "participant":
        q = q.eq("participant_id", user.participant["id"])
    if state:
        q = q.eq("state", state)
    if priority == "urgent":
        q = q.lte("priority_rank", 1).not_.in_("state", ["CLOSED", "REJECTED"])
    if user.role != "participant":
        q = q.order("priority_rank")
    r = (
        q.order("first_received_at", desc=True)
        .range((page - 1) * 25, page * 25 - 1)
        .execute()
    )
    rows = r.data or []
    if user.role == "participant":
        rows = [
            {
                k: c.get(k)
                for k in ("id", "state", "created_at", "updated_at", "version")
            }
            for c in rows
        ]
    return {"data": rows, "total": r.count, "page": page}


@router.get("/cases/{case_id}")
def detail(case_id: UUID, user: Identity = Depends(ready)):
    ca = case_access(case_id, user)
    messages = (
        supabase.table("clinops_messages")
        .select("*,clinops_attachments(id,filename,content_type,size_bytes)")
        .eq("hospital_id", user.hospital_id)
        .eq("case_id", str(case_id))
        .order("created_at")
        .execute()
        .data
        or []
    )
    if user.role == "participant":
        ca = {
            k: ca.get(k)
            for k in (
                "id",
                "state",
                "created_at",
                "updated_at",
                "version",
                "participant_id",
            )
        }
        messages = [
            {
                k: m.get(k)
                for k in (
                    "id",
                    "direction",
                    "body",
                    "created_at",
                    "clinops_attachments",
                )
            }
            for m in messages
        ]
        audit = []
    else:
        audit = (
            supabase.table("clinops_audit")
            .select("*")
            .eq("hospital_id", user.hospital_id)
            .eq("case_id", str(case_id))
            .order("created_at")
            .execute()
            .data
            or []
        )
    deliveries = (
        []
        if user.role == "participant"
        else supabase.table("clinops_outbox")
        .select(
            "id,message_id,channel,body,purpose,state,delivery_status,provider_receipt,last_error,created_at"
        )
        .eq("hospital_id", user.hospital_id)
        .eq("case_id", str(case_id))
        .order("created_at")
        .execute()
        .data
        or []
    )
    return {"case": ca, "messages": messages, "audit": audit, "deliveries": deliveries}


@router.post("/reports", status_code=201)
def submit(body: Report, request: Request, user: Identity = Depends(ready)):
    limited(request, "report:" + user.member_id, 30, 3600)
    if user.role != "participant":
        raise HTTPException(403, "Use the participant workspace to submit a report")
    if not body.body.strip() and not body.attachment_ids:
        raise HTTPException(422, "Write a message or attach a file")
    if body.case_id:
        case_access(body.case_id, user)
    content = body.model_dump(mode="json", exclude={"idempotency_key"})
    fingerprint = hashlib.sha256(
        json.dumps(content, sort_keys=True).encode()
    ).hexdigest()
    try:
        r = supabase.rpc(
            "clinops_submit",
            {
                "h": user.hospital_id,
                "p": user.participant["id"],
                "actor": user.member_id,
                "c": str(body.case_id) if body.case_id else None,
                "text_body": body.body.strip(),
                "ch": "portal",
                "idem": str(body.idempotency_key),
                "fingerprint": fingerprint,
                "attachment_ids": [str(x) for x in body.attachment_ids],
            },
        ).execute()
    except Exception as e:
        if "Idempotency" in str(e):
            raise HTTPException(
                409, "This submission has already been used with different content"
            )
        if "Attachment" in str(e):
            raise HTTPException(
                409, "An attachment is unavailable. Please upload it again."
            )
        logger.exception("Report transaction failed")
        raise HTTPException(
            503,
            "Your report was not saved. Please retry; your message remains on this screen.",
        )
    return r.data


@router.post("/uploads")
def upload(body: Upload, request: Request, user: Identity = Depends(ready)):
    limited(request, "upload:" + user.member_id, 40, 3600)
    aid = str(uuid4())
    extensions = {
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp",
        "image/heic": ".heic",
        "application/pdf": ".pdf",
        "text/plain": ".txt",
    }
    suffix = extensions.get(
        body.content_type, "." + body.content_type.split("/")[1].replace("x-", "")
    )
    path = f"{user.hospital_id}/{user.member_id}/{aid}{suffix}"
    signed = supabase.storage.from_(BUCKET).create_signed_upload_url(path)
    supabase.table("clinops_attachments").insert(
        {
            "id": aid,
            "hospital_id": user.hospital_id,
            "uploaded_by": user.member_id,
            "storage_path": path,
            "filename": PurePath(body.filename).name,
            "content_type": body.content_type,
            "size_bytes": body.size_bytes,
        }
    ).execute()
    return {"id": aid, "path": path, "token": signed["token"]}


@router.post("/uploads/{attachment_id}/complete")
def upload_complete(attachment_id: UUID, user: Identity = Depends(ready)):
    f = one(
        "clinops_attachments",
        id=attachment_id,
        hospital_id=user.hospital_id,
        uploaded_by=user.member_id,
    )
    if not f:
        raise HTTPException(404, "Upload not found")
    folder, name = f["storage_path"].rsplit("/", 1)
    objects = supabase.storage.from_(BUCKET).list(folder, {"search": name})
    obj = next((x for x in objects if x.get("name") == name), None)
    if not obj or int((obj.get("metadata") or {}).get("size", 0)) != f["size_bytes"]:
        raise HTTPException(422, "Upload is incomplete or its size does not match")
    mime = (obj.get("metadata") or {}).get("mimetype", "").split(";")[0]
    if mime != f["content_type"]:
        raise HTTPException(422, "File type does not match the upload")
    supabase.table("clinops_attachments").update({"verified": True}).eq(
        "id", str(attachment_id)
    ).eq("hospital_id", user.hospital_id).execute()
    return {"success": True}


@router.get("/attachments/{attachment_id}")
def attachment(attachment_id: UUID, user: Identity = Depends(ready)):
    f = one("clinops_attachments", id=attachment_id, hospital_id=user.hospital_id)
    if not f or not f["message_id"]:
        raise HTTPException(404, "File not found")
    msg = one("clinops_messages", id=f["message_id"], hospital_id=user.hospital_id)
    case_access(msg["case_id"], user)
    signed = supabase.storage.from_(BUCKET).create_signed_url(f["storage_path"], 60)
    return {"url": signed.get("signedURL") or signed.get("signedUrl")}


@router.post("/cases/{case_id}/decision")
def decide(case_id: UUID, body: Decision, user: Identity = Depends(staff)):
    case_access(case_id, user)
    changes = body.model_dump(
        mode="json", exclude_unset=True, exclude={"expected_version", "state", "reply"}
    )
    if body.regulatory_deadline and not (
        body.deadline_reason and body.deadline_rule_version
    ):
        raise HTTPException(
            422, "Record the reporting rule and reason for this deadline"
        )
    try:
        r = supabase.rpc(
            "clinops_transition",
            {
                "h": user.hospital_id,
                "c": str(case_id),
                "actor": user.member_id,
                "expected_version": body.expected_version,
                "new_state": body.state,
                "changes": changes,
                "reply": body.reply.strip(),
            },
        ).execute()
    except Exception as e:
        if "CASE_CONFLICT" in str(e):
            raise HTTPException(
                409,
                "Another person updated this case. Reload before making a decision.",
            )
        if any(
            x in str(e) for x in ("INVALID_TRANSITION", "required", "Invalid assignee")
        ):
            raise HTTPException(
                422,
                "This case action is not valid. Check the state, assessment, and review notes.",
            )
        raise
    return {"data": r.data}


@router.get("/stats")
def stats(user: Identity = Depends(staff)):
    return supabase.rpc("clinops_stats", {"h": user.hospital_id}).execute().data


@router.get("/participants")
def participants(user: Identity = Depends(staff)):
    return {
        "data": supabase.table("clinops_participants")
        .select(
            "*,clinops_memberships(full_name,login_name,active),clinops_trials(name)"
        )
        .eq("hospital_id", user.hospital_id)
        .order("created_at", desc=True)
        .limit(200)
        .execute()
        .data
    }


@router.get("/trials")
def trials(user: Identity = Depends(ready)):
    q = supabase.table("clinops_trials").select("*").eq("hospital_id", user.hospital_id)
    if user.role == "participant":
        q = q.eq("id", user.participant["trial_id"])
    return {"data": q.order("name").execute().data}


@router.post("/trials", status_code=201)
def create_trial(body: TrialInput, user: Identity = Depends(admin)):
    return {
        "data": supabase.table("clinops_trials")
        .insert({"hospital_id": user.hospital_id, **body.model_dump()})
        .execute()
        .data[0]
    }


@router.get("/members")
def members(user: Identity = Depends(staff)):
    return {
        "data": supabase.table("clinops_memberships")
        .select("id,role,full_name,login_name,active,created_at")
        .eq("hospital_id", user.hospital_id)
        .order("created_at", desc=True)
        .execute()
        .data
    }


@router.post("/accounts", status_code=201)
def account(body: Account, user: Identity = Depends(staff)):
    if body.role != "participant" and user.role != "admin":
        raise HTTPException(403, "Only hospital admins can create staff accounts")
    if body.role == "participant" and (
        not body.trial_id
        or not one(
            "clinops_trials",
            id=body.trial_id,
            hospital_id=user.hospital_id,
            active=True,
        )
    ):
        raise HTTPException(422, "Choose an active trial in this hospital")
    alias = body.login_name.lower()
    if one("clinops_memberships", hospital_id=user.hospital_id, login_name=alias):
        raise HTTPException(409, "This login name is already in use")
    password = secrets.token_urlsafe(15)
    email = f"{uuid4().hex}@participants.clinops.invalid"
    created = supabase.auth.admin.create_user(
        {"email": email, "password": password, "email_confirm": True}
    ).user
    try:
        member = (
            supabase.table("clinops_memberships")
            .insert(
                {
                    "hospital_id": user.hospital_id,
                    "user_id": str(created.id),
                    "role": body.role,
                    "full_name": body.full_name,
                    "login_name": alias,
                    "contact_email": body.email,
                    "contact_phone": body.phone,
                }
            )
            .execute()
            .data[0]
        )
        if body.role == "participant":
            supabase.table("clinops_participants").insert(
                {
                    "hospital_id": user.hospital_id,
                    "membership_id": member["id"],
                    "trial_id": str(body.trial_id),
                    "participant_code": alias.upper(),
                    "email": body.email,
                    "phone": body.phone,
                    "language": body.language,
                    "telegram_id": body.telegram_id,
                }
            ).execute()
        supabase.table("clinops_audit").insert(
            {
                "hospital_id": user.hospital_id,
                "actor_id": user.member_id,
                "action": "ACCOUNT_CREATED",
                "details": {"membership_id": member["id"], "role": body.role},
            }
        ).execute()
    except Exception as error:
        logger.error("Account creation failed: %s", type(error).__name__)
        supabase.auth.admin.delete_user(str(created.id))
        raise HTTPException(
            503, "Account creation failed and was rolled back. Please retry."
        )
    return {
        "login_name": alias,
        "temporary_password": password,
        "hospital_code": user.hospital["entry_code"],
        "must_change_password": True,
    }


@router.post("/members/{member_id}/deactivate")
def deactivate(member_id: UUID, user: Identity = Depends(admin)):
    m = one("clinops_memberships", id=member_id, hospital_id=user.hospital_id)
    if not m:
        raise HTTPException(404, "Account not found")
    if m["id"] == user.member_id:
        raise HTTPException(422, "You cannot deactivate your own account")
    if m["role"] == "admin":
        n = (
            supabase.table("clinops_memberships")
            .select("id", count="exact")
            .eq("hospital_id", user.hospital_id)
            .eq("role", "admin")
            .eq("active", True)
            .execute()
            .count
        )
        if n <= 1:
            raise HTTPException(422, "Keep at least one active hospital administrator")
    supabase.rpc(
        "clinops_deactivate",
        {"h": user.hospital_id, "target": str(member_id), "actor": user.member_id},
    ).execute()
    return {"success": True}


@router.post("/members/{member_id}/reset-password")
def reset(member_id: UUID, user: Identity = Depends(staff)):
    m = one(
        "clinops_memberships", id=member_id, hospital_id=user.hospital_id, active=True
    )
    if not m or (user.role == "staff" and m["role"] != "participant"):
        raise HTTPException(404, "Account not found")
    password = secrets.token_urlsafe(15)
    supabase.auth.admin.update_user_by_id(m["user_id"], {"password": password})
    supabase.table("clinops_memberships").update(
        {
            "must_change_password": True,
            "session_valid_after": datetime.now(timezone.utc).isoformat(),
        }
    ).eq("id", str(member_id)).eq("hospital_id", user.hospital_id).execute()
    return {
        "login_name": m["login_name"],
        "temporary_password": password,
        "hospital_code": user.hospital["entry_code"],
    }


@router.patch("/hospital")
def edit_hospital(body: HospitalInput, user: Identity = Depends(admin)):
    return public_hospital(
        supabase.table("clinops_hospitals")
        .update(body.model_dump())
        .eq("id", user.hospital_id)
        .execute()
        .data[0]
    )


@router.post("/hospital/rotate-code")
def rotate_code(user: Identity = Depends(admin)):
    code = secrets.token_hex(4).upper()
    return public_hospital(
        supabase.table("clinops_hospitals")
        .update({"entry_code": code})
        .eq("id", user.hospital_id)
        .execute()
        .data[0]
    )


@router.get("/integrations")
def integrations(user: Identity = Depends(admin)):
    rows = (
        supabase.table("clinops_integrations")
        .select("*")
        .eq("hospital_id", user.hospital_id)
        .execute()
        .data
        or []
    )
    for r in rows:
        from portal.channels import settings

        r.update(settings(r))
    return {"data": rows}


@router.post("/integrations", status_code=201)
def add_integration(body: IntegrationInput, user: Identity = Depends(admin)):
    # Env reference, not a credential. Credentials are provisioned by the operator.
    allowed_prefix = f"CLINOPS_{user.hospital_id.replace('-', '').upper()}_"
    if not body.secret_env.startswith(allowed_prefix):
        raise HTTPException(
            422, f"Use a hospital-specific secret reference beginning {allowed_prefix}"
        )
    combinations = {
        "meta": {"whatsapp"},
        "telegram": {"telegram"},
        "africastalking": {"sms", "ussd"},
        "smtp": {"email"},
        "gateway": {"email", "whatsapp", "telegram", "sms", "voice"},
    }
    if body.provider not in combinations[body.adapter]:
        raise HTTPException(
            422, "Choose an adapter compatible with the selected channel"
        )
    from portal.channels import settings

    if body.enabled and not settings(body.model_dump())["configured"]:
        raise HTTPException(
            422, "Provision the integration secret on the server before enabling it"
        )
    return {
        "data": supabase.table("clinops_integrations")
        .insert({"hospital_id": user.hospital_id, **body.model_dump()})
        .execute()
        .data[0]
    }


@router.post("/integrations/{integration_id}/toggle")
def toggle_integration(integration_id: UUID, user: Identity = Depends(admin)):
    r = one("clinops_integrations", id=integration_id, hospital_id=user.hospital_id)
    if not r:
        raise HTTPException(404, "Integration not found")
    from portal.channels import settings

    if not r["enabled"] and not settings(r)["configured"]:
        raise HTTPException(422, "Provision the integration secret first")
    supabase.table("clinops_integrations").update({"enabled": not r["enabled"]}).eq(
        "id", str(integration_id)
    ).eq("hospital_id", user.hospital_id).execute()
    return {"success": True}


@router.get("/operations")
def operations(user: Identity = Depends(staff)):
    result = {}
    result["notifications"] = (
        supabase.table("clinops_notifications")
        .select("*")
        .eq("hospital_id", user.hospital_id)
        .order("created_at", desc=True)
        .limit(30)
        .execute()
        .data
    )
    for table, key in [("clinops_jobs", "jobs"), ("clinops_outbox", "deliveries")]:
        result[key] = (
            supabase.table(table)
            .select("id,case_id,state,attempts,last_error,created_at")
            .eq("hospital_id", user.hospital_id)
            .in_("state", ["pending", "running", "failed"])
            .order("created_at", desc=True)
            .limit(100)
            .execute()
            .data
        )
    result["unmatched"] = (
        supabase.table("clinops_unmatched")
        .select("id,sender,body,media,state,last_error,created_at,integration_id")
        .eq("hospital_id", user.hospital_id)
        .eq("resolved", False)
        .limit(100)
        .execute()
        .data
    )
    return result


class LinkReport(BaseModel):
    participant_id: UUID


@router.post("/unmatched/{report_id}/link")
def link_unmatched(report_id: UUID, body: LinkReport, user: Identity = Depends(staff)):
    r = one("clinops_unmatched", id=report_id, hospital_id=user.hospital_id)
    p = one(
        "clinops_participants", id=body.participant_id, hospital_id=user.hospital_id
    )
    if not r or not p:
        raise HTTPException(404, "Report or participant not found")
    if r["resolved"] or r["state"] == "running":
        raise HTTPException(
            409, "This report has already been linked or is currently processing"
        )
    supabase.rpc(
        "clinops_link_ingress",
        {
            "h": user.hospital_id,
            "record_id": str(report_id),
            "p": str(body.participant_id),
            "actor": user.member_id,
        },
    ).execute()
    return {"queued": True}


@router.get("/signals")
def signals(user: Identity = Depends(staff)):
    return {
        "data": supabase.table("clinops_signals")
        .select("*")
        .eq("hospital_id", user.hospital_id)
        .order("updated_at", desc=True)
        .limit(100)
        .execute()
        .data
    }


class SignalDecision(BaseModel):
    state: str = Field(pattern="^(OPEN|INVESTIGATING|DISMISSED|CLOSED)$")
    notes: str = Field(min_length=1, max_length=5000)


@router.post("/signals/{signal_id}")
def signal_decision(
    signal_id: UUID, body: SignalDecision, user: Identity = Depends(staff)
):
    r = (
        supabase.table("clinops_signals")
        .update(
            {**body.model_dump(), "updated_at": datetime.now(timezone.utc).isoformat()}
        )
        .eq("id", str(signal_id))
        .eq("hospital_id", user.hospital_id)
        .execute()
        .data
    )
    if not r:
        raise HTTPException(404, "Signal not found")
    supabase.table("clinops_audit").insert(
        {
            "hospital_id": user.hospital_id,
            "actor_id": user.member_id,
            "action": "SIGNAL_REVIEW",
            "details": {"signal_id": str(signal_id), **body.model_dump()},
        }
    ).execute()
    return {"data": r[0]}


@router.post("/jobs/{job_id}/retry")
def retry_job(job_id: UUID, user: Identity = Depends(staff)):
    r = (
        supabase.table("clinops_jobs")
        .update(
            {
                "state": "pending",
                "attempts": 0,
                "available_at": datetime.now(timezone.utc).isoformat(),
                "lease_token": None,
                "last_error": None,
            }
        )
        .eq("hospital_id", user.hospital_id)
        .eq("id", str(job_id))
        .eq("state", "failed")
        .execute()
        .data
    )
    if not r:
        raise HTTPException(409, "Only failed jobs can be retried")
    return {"success": True}


@router.get("/analytics")
def analytics(user: Identity = Depends(staff)):
    return supabase.rpc("clinops_analytics", {"h": user.hospital_id}).execute().data


@router.get("/deadlines")
def deadlines(user: Identity = Depends(staff)):
    return {
        "data": supabase.table("clinops_cases")
        .select(
            "id,state,regulatory_deadline,deadline_reason,deadline_rule_version,clinops_trials(name)"
        )
        .eq("hospital_id", user.hospital_id)
        .not_.is_("regulatory_deadline", "null")
        .not_.in_("state", ["CLOSED", "REJECTED", "SUBMITTED"])
        .order("regulatory_deadline")
        .limit(200)
        .execute()
        .data
    }


class RetryQueueInput(BaseModel):
    confirmed_not_accepted: bool = False


@router.post("/queues/{queue}/{record_id}/retry")
def retry_delivery(
    queue: str,
    record_id: UUID,
    body: RetryQueueInput | None = None,
    user: Identity = Depends(staff),
):
    tables = {"deliveries": "clinops_outbox", "ingress": "clinops_unmatched"}
    if queue not in tables:
        raise HTTPException(404, "Queue not found")
    if queue == "deliveries":
        current = one("clinops_outbox", id=record_id, hospital_id=user.hospital_id)
        if (
            current
            and current.get("delivery_status") == "unknown"
            and not (body and body.confirmed_not_accepted)
        ):
            raise HTTPException(
                422,
                "Check the provider first. Confirm it did not accept this message before retrying.",
            )
    rows = (
        supabase.table(tables[queue])
        .update(
            {
                **({"delivery_status": "queued"} if queue == "deliveries" else {}),
                "state": "pending",
                "attempts": 0,
                "available_at": datetime.now(timezone.utc).isoformat(),
                "lease_until": None,
                "lease_token": None,
                "last_error": None,
            }
        )
        .eq("hospital_id", user.hospital_id)
        .eq("id", str(record_id))
        .eq("state", "failed")
        .execute()
        .data
    )
    if not rows:
        raise HTTPException(409, "Only failed records can be retried")
    return {"success": True}


class StaffReport(Report):
    participant_id: UUID


@router.post("/staff-reports", status_code=201)
def staff_submit(body: StaffReport, request: Request, user: Identity = Depends(staff)):
    limited(request, "staff-report:" + user.member_id, 60, 3600)
    p = one(
        "clinops_participants", id=body.participant_id, hospital_id=user.hospital_id
    )
    if not p:
        raise HTTPException(404, "Participant not found")
    if body.case_id:
        ca = case_access(body.case_id, user)
        if ca["participant_id"] != p["id"]:
            raise HTTPException(422, "Case belongs to another participant")
    if not body.body.strip() and not body.attachment_ids:
        raise HTTPException(422, "Write a message or attach a file")
    fingerprint = hashlib.sha256(
        json.dumps(
            body.model_dump(mode="json", exclude={"idempotency_key"}), sort_keys=True
        ).encode()
    ).hexdigest()
    return (
        supabase.rpc(
            "clinops_submit",
            {
                "h": user.hospital_id,
                "p": p["id"],
                "actor": user.member_id,
                "c": str(body.case_id) if body.case_id else None,
                "text_body": body.body.strip(),
                "ch": "staff-import",
                "idem": str(body.idempotency_key),
                "fingerprint": fingerprint,
                "attachment_ids": [str(x) for x in body.attachment_ids],
            },
        )
        .execute()
        .data
    )


@router.get("/cases/{case_id}/export")
def export_case(case_id: UUID, user: Identity = Depends(staff)):
    data = detail(case_id, user)
    supabase.table("clinops_audit").insert(
        {
            "hospital_id": user.hospital_id,
            "actor_id": user.member_id,
            "case_id": str(case_id),
            "action": "CASE_EXPORTED",
            "details": {"version": data["case"]["version"]},
        }
    ).execute()
    return {
        "schema_version": 2,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "hospital_name": user.hospital["name"],
        **data,
    }


@router.get("/reporting-channels")
def reporting_channels(user: Identity = Depends(ready)):
    rows = (
        supabase.table("clinops_integrations")
        .select(
            "id,provider,label,public_address,adapter,secret_env,account_identifier"
        )
        .eq("hospital_id", user.hospital_id)
        .eq("enabled", True)
        .execute()
        .data
        or []
    )
    from portal.channels import settings

    return {
        "data": [
            {k: r[k] for k in ("id", "provider", "label", "public_address")}
            for r in rows
            if r["public_address"] and settings(r)["configured"]
        ]
    }


class ReplyInput(BaseModel):
    expected_version: int = Field(ge=1)
    body: str = Field(min_length=1, max_length=10000)


@router.post("/cases/{case_id}/reply")
def send_reply(case_id: UUID, body: ReplyInput, user: Identity = Depends(staff)):
    case_access(case_id, user)
    try:
        result = (
            supabase.rpc(
                "clinops_save_reply",
                {
                    "h": user.hospital_id,
                    "c": str(case_id),
                    "actor": user.member_id,
                    "expected_version": body.expected_version,
                    "reply": body.body.strip(),
                },
            )
            .execute()
            .data
        )
    except Exception as e:
        if "CASE_CONFLICT" in str(e):
            raise HTTPException(409, "Case changed. Refresh before sending your reply.")
        raise
    return {"message_id": result, "saved": True}


class AlertSubscription(BaseModel):
    integration_id: UUID
    destination: str = Field(min_length=1, max_length=200)
    consent: bool
    enabled: bool = True


@router.get("/alert-subscriptions")
def subscriptions(user: Identity = Depends(staff)):
    channels = (
        supabase.table("clinops_integrations")
        .select("id,label,provider,enabled")
        .eq("hospital_id", user.hospital_id)
        .in_("provider", ["email", "whatsapp", "telegram"])
        .execute()
        .data
        or []
    )
    rows = (
        supabase.table("clinops_alert_subscriptions")
        .select("*")
        .eq("hospital_id", user.hospital_id)
        .eq("membership_id", user.member_id)
        .execute()
        .data
        or []
    )
    return {"data": rows, "channels": channels}


@router.post("/alert-subscriptions")
def subscribe(body: AlertSubscription, user: Identity = Depends(staff)):
    cfg = one(
        "clinops_integrations", id=body.integration_id, hospital_id=user.hospital_id
    )
    if not cfg or cfg["provider"] not in ("email", "whatsapp", "telegram"):
        raise HTTPException(422, "Choose a hospital alert channel")
    if not body.consent:
        raise HTTPException(422, "Consent is required for external notifications")
    import re

    destination = body.destination.strip()
    patterns = {
        "email": r"[^\s@]+@[^\s@]+\.[^\s@]+",
        "whatsapp": r"\+[1-9][0-9]{6,14}",
        "telegram": r"[0-9]{1,20}",
    }
    if not re.fullmatch(patterns[cfg["provider"]], destination):
        raise HTTPException(
            422,
            "Use a valid email, +country-code phone number, or private Telegram chat ID",
        )
    data = {
        "hospital_id": user.hospital_id,
        "membership_id": user.member_id,
        "integration_id": str(body.integration_id),
        "destination": destination,
        "enabled": body.enabled,
        "consented_at": datetime.now(timezone.utc).isoformat(),
    }
    supabase.table("clinops_alert_subscriptions").upsert(
        data, on_conflict="membership_id,integration_id"
    ).execute()
    return {"saved": True}


class GuidanceInput(BaseModel):
    trial_id: UUID
    title: str = Field(min_length=2, max_length=150)
    body: str = Field(min_length=10, max_length=5000)
    version: str = Field(min_length=1, max_length=100)
    clinical_approval_confirmed: bool


@router.get("/guidance")
def guidance(trial_id: UUID | None = None, user: Identity = Depends(staff)):
    query = (
        supabase.table("clinops_guidance")
        .select("*")
        .eq("hospital_id", user.hospital_id)
        .eq("active", True)
    )
    if trial_id:
        query = query.eq("trial_id", str(trial_id))
    return {"data": query.order("approved_at", desc=True).execute().data or []}


@router.post("/guidance")
def add_guidance(body: GuidanceInput, user: Identity = Depends(admin)):
    if not body.clinical_approval_confirmed:
        raise HTTPException(
            422, "Confirm that the study clinical lead approved this wording"
        )
    if not one("clinops_trials", id=body.trial_id, hospital_id=user.hospital_id):
        raise HTTPException(404, "Trial not found")
    data = body.model_dump(mode="json", exclude={"clinical_approval_confirmed"})
    return {
        "data": supabase.table("clinops_guidance")
        .insert(
            {**data, "hospital_id": user.hospital_id, "approved_by": user.member_id}
        )
        .execute()
        .data[0]
    }


@router.post("/guidance/{guidance_id}/retire")
def retire_guidance(guidance_id: UUID, user: Identity = Depends(admin)):
    row = one("clinops_guidance", id=guidance_id, hospital_id=user.hospital_id)
    if not row:
        raise HTTPException(404, "Guidance not found")
    supabase.table("clinops_guidance").update({"active": False}).eq(
        "id", str(guidance_id)
    ).eq("hospital_id", user.hospital_id).execute()
    return {"saved": True}
