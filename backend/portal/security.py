import hashlib
import base64
import json
from datetime import datetime
from dataclasses import dataclass
from uuid import UUID
from fastapi import Depends, Header, HTTPException, Request
from database.client import supabase


@dataclass
class Identity:
    user_id: str
    membership: dict
    hospital: dict
    participant: dict | None

    @property
    def hospital_id(self):
        return self.hospital["id"]

    @property
    def member_id(self):
        return self.membership["id"]

    @property
    def role(self):
        return self.membership["role"]


def one(table, **filters):
    query = supabase.table(table).select("*")
    for key, value in filters.items():
        query = query.eq(key, str(value) if isinstance(value, UUID) else value)
    rows = query.limit(1).execute().data or []
    return rows[0] if rows else None


def limited(request: Request, purpose: str, limit: int = 20, seconds: int = 60):
    # Trust the socket peer, not arbitrary X-Forwarded-For headers. Configure
    # uvicorn's trusted proxy list at deployment when behind a reverse proxy.
    peer = request.client.host if request.client else "unknown"
    key = hashlib.sha256(f"{purpose}:{peer}".encode()).hexdigest()
    if (
        not supabase.rpc(
            "clinops_rate_limit", {"k": key, "max_hits": limit, "seconds": seconds}
        )
        .execute()
        .data
    ):
        raise HTTPException(
            429,
            "Too many attempts. Please try again shortly.",
            headers={"Retry-After": str(seconds)},
        )


def identity(authorization: str = Header(default=""), x_hospital_id: UUID = Header()):
    if not authorization.startswith("Bearer "):
        raise HTTPException(401, "Please sign in")
    try:
        user = supabase.auth.get_user(authorization[7:]).user
    except Exception:
        raise HTTPException(401, "Session expired. Please sign in again.")
    if not user:
        raise HTTPException(401, "Please sign in")
    hospital = one("clinops_hospitals", id=x_hospital_id, active=True)
    member = one(
        "clinops_memberships", hospital_id=x_hospital_id, user_id=user.id, active=True
    )
    if not hospital or not member:
        raise HTTPException(
            403, "This account does not belong to the selected hospital"
        )
    if member.get("session_valid_after"):
        try:
            encoded = authorization[7:].split(".")[1]
            claims = json.loads(
                base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
            )
            cutoff = datetime.fromisoformat(
                member["session_valid_after"].replace("Z", "+00:00")
            ).timestamp()
            if claims.get("iat", 0) < cutoff:
                raise ValueError("Session revoked")
        except (ValueError, KeyError, IndexError, TypeError):
            raise HTTPException(401, "Your credentials changed. Please sign in again.")
    participant = (
        one(
            "clinops_participants",
            membership_id=member["id"],
            hospital_id=x_hospital_id,
        )
        if member["role"] == "participant"
        else None
    )
    if member["role"] == "participant" and not participant:
        raise HTTPException(
            403, "Your participant registration is incomplete. Contact your care team."
        )
    return Identity(str(user.id), member, hospital, participant)


def ready(user: Identity = Depends(identity)):
    if user.membership["must_change_password"]:
        raise HTTPException(403, "Please change your temporary password first")
    return user


def staff(user: Identity = Depends(ready)):
    if user.role not in ("admin", "staff"):
        raise HTTPException(403, "Staff access required")
    return user


def admin(user: Identity = Depends(staff)):
    if user.role != "admin":
        raise HTTPException(403, "Hospital administrator access required")
    return user


def case_access(case_id: UUID | str, user: Identity):
    case = one("clinops_cases", id=str(case_id), hospital_id=user.hospital_id)
    if not case or (
        user.role == "participant" and case["participant_id"] != user.participant["id"]
    ):
        raise HTTPException(404, "Report not found")
    return case


def public_hospital(h):
    return {
        k: h[k]
        for k in (
            "id",
            "name",
            "entry_code",
            "city",
            "support_phone",
            "support_email",
            "emergency_message",
        )
    }
