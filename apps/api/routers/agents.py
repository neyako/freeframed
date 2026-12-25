"""Agent logins (workspace owner only), one per machine. AI agents upload cuts,
reply to feedback and wait for approval through the ffd CLI.

The CLI and its guide are served here too (no auth: they're the open-source
files), so an agent can install ffd straight from the freeframed it talks to.
"""
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from ..database import get_db
from ..models.user import User
from ..schemas.agent import AgentName, AgentResponse, AgentTokenResponse
from ..services.agent_service import new_agent
from ..middleware.auth import get_current_user, require_admin

router = APIRouter(tags=["agents"])

# apps/cli, copied into the API image next to apps/api
_CLI_DIR = Path(__file__).resolve().parents[2] / "cli"


def _response(agent: User) -> AgentResponse:
    return AgentResponse(id=agent.id, name=agent.name, connected_at=agent.created_at)


@router.get("/agents", response_model=list[AgentResponse])
def list_agents(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    agents = db.query(User).filter(
        User.is_agent.is_(True), User.deleted_at.is_(None),
    ).order_by(User.created_at).all()
    return [_response(a) for a in agents]


@router.post("/agents", response_model=AgentTokenResponse, status_code=status.HTTP_201_CREATED)
def connect_agent(db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    agent, token = new_agent(admin.id)
    db.add(agent)
    db.commit()
    return AgentTokenResponse(agent=_response(agent), token=token)


@router.put("/agents/me", response_model=AgentResponse)
def name_agent(body: AgentName, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """`ffd login` names the agent after its machine."""
    if not user.is_agent:
        raise HTTPException(status_code=403, detail="Only for agent tokens")
    user.name = body.name
    db.commit()
    return _response(user)


@router.delete("/agents/{agent_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_agent(agent_id: uuid.UUID, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """Revoke one machine's login. Its uploads and comments stay."""
    agent = db.query(User).filter(
        User.id == agent_id, User.is_agent.is_(True), User.deleted_at.is_(None),
    ).first()
    if agent:
        agent.api_token_hash = None
        agent.deleted_at = datetime.now(timezone.utc)
        db.commit()


@router.get("/cli/ffd", include_in_schema=False)
def download_ffd():
    return FileResponse(_CLI_DIR / "ffd.py", media_type="text/x-python", filename="ffd")


@router.get("/cli/guide", include_in_schema=False)
def ffd_guide():
    """The review-loop skill, printed by `ffd guide`."""
    return FileResponse(_CLI_DIR / "skills" / "freeframed-review" / "SKILL.md", media_type="text/markdown")
