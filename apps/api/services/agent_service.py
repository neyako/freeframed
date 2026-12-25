"""Agent accounts: non-login users that AI agents drive with an API token.

`ffd login` is per machine and every AI tool there shares it, so an account is
one machine's login, not one AI, and carries the machine's name ("Agent" until
`ffd login` reports it). The token is shown once at creation; only its sha256
is stored. Tokens carry a fixed prefix so auth can tell them from JWTs without
decoding.
"""
import hashlib
import secrets
import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy.orm import Session

from ..models.user import User, UserStatus

TOKEN_PREFIX = "ffd_"
AGENT_NAME = "Agent"  # until the machine reports its own
AGENT_AVATAR_URL = "/agents/agent.svg"  # apps/web/public/agents/


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_agent(invited_by_id: uuid.UUID) -> tuple[User, str]:
    """An unsaved agent account and its token."""
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    agent = User(
        id=uuid.uuid4(),
        # users.email is unique and required; agents never receive mail
        email=f"{uuid.uuid4().hex}@agents.freeframed.local",
        name=AGENT_NAME,
        avatar_url=AGENT_AVATAR_URL,
        is_agent=True,
        status=UserStatus.active,
        email_verified=True,
        api_token_hash=hash_token(token),
        invited_by_id=invited_by_id,
        created_at=datetime.now(timezone.utc),
    )
    return agent, token


def user_for_api_token(db: Session, token: str) -> Optional[User]:
    if not token.startswith(TOKEN_PREFIX):
        return None
    user = db.query(User).filter(
        User.api_token_hash == hash_token(token),
        User.is_agent.is_(True),
        User.deleted_at.is_(None),
    ).first()
    if not user or user.status != UserStatus.active:
        return None
    return user
