import logging
import uuid
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.user import User
from ..models.asset import Asset
from ..models.approval import Approval, ApprovalStatus
from ..schemas.approval import ApprovalCreate, ApprovalResponse
from ..schemas.comment import AuthorInfo
from ..services.approval_service import get_active_version, upsert_approval
from ..services import avatar_service
from ..services.email_service import send_approval_email
from ..services.permissions import get_asset_or_404, require_asset_access
from ..services.workspace_service import get_workspace_name
from ..config import settings

router = APIRouter(tags=["approvals"])
logger = logging.getLogger(__name__)


def _require_human_reviewer(user: User) -> None:
    # Approval is the human's hand-off signal to the agent; agents only revise
    if user.is_agent:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Agents can't approve or reject")


def _creator_to_email(db: Session, asset: Asset, current_user: User) -> User | None:
    if asset.created_by == current_user.id:
        return None
    return db.query(User).filter(
        User.id == asset.created_by,
        User.deleted_at.is_(None),
        User.is_agent.is_(False),
    ).first()


def _record_decision(
    asset_id: uuid.UUID,
    body: ApprovalCreate,
    decision: ApprovalStatus,
    db: Session,
    current_user: User,
) -> Approval:
    _require_human_reviewer(current_user)
    asset = get_asset_or_404(db, asset_id)
    require_asset_access(db, asset, current_user)
    version = get_active_version(db, asset, body.version_id)
    version_creator_id = version.created_by if version.created_by is not None else asset.created_by
    if version_creator_id == current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You cannot review your own upload",
        )

    approval = upsert_approval(db, asset, body.version_id, current_user, decision, body.note)

    creator = _creator_to_email(db, asset, current_user)
    workspace_name = get_workspace_name(db)
    email_payload = None if creator is None else {
        "to_email": creator.email,
        "reviewer_name": current_user.name,
        "asset_name": asset.name,
        "status": decision.value,
        "asset_link": f"{settings.frontend_url}/assets/{asset_id}",
        "note": body.note,
        "workspace_name": workspace_name,
    }
    db.commit()
    if email_payload is not None:
        try:
            send_approval_email(**email_payload)
        except RuntimeError:
            logger.warning("Failed to start approval email dispatch")

    return approval


@router.post("/assets/{asset_id}/approve", response_model=ApprovalResponse)
def approve_asset(
    asset_id: uuid.UUID,
    body: ApprovalCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return _record_decision(asset_id, body, ApprovalStatus.approved, db, current_user)


@router.post("/assets/{asset_id}/reject", response_model=ApprovalResponse)
def reject_asset(
    asset_id: uuid.UUID,
    body: ApprovalCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return _record_decision(asset_id, body, ApprovalStatus.rejected, db, current_user)


@router.delete("/assets/{asset_id}/approval", status_code=status.HTTP_204_NO_CONTENT)
def withdraw_approval(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Undo the caller's approve/reject on a version."""
    asset = get_asset_or_404(db, asset_id)
    require_asset_access(db, asset, current_user)
    get_active_version(db, asset, version_id)
    approval = db.query(Approval).filter(
        Approval.version_id == version_id,
        Approval.user_id == current_user.id,
        Approval.deleted_at.is_(None),
    ).first()
    if approval is not None:
        approval.deleted_at = datetime.now(timezone.utc)
        db.commit()


@router.get("/assets/{asset_id}/approvals", response_model=list[ApprovalResponse])
def list_approvals(
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    asset = get_asset_or_404(db, asset_id)
    require_asset_access(db, asset, current_user)
    get_active_version(db, asset, version_id)
    approvals = db.query(Approval).filter(
        Approval.asset_id == asset_id,
        Approval.version_id == version_id,
        Approval.deleted_at.is_(None),
    ).all()

    user_ids = {a.user_id for a in approvals}
    users = (
        # allow-soft-deleted: approval history retains reviewer name after removal
        {u.id: u for u in db.query(User).filter(User.id.in_(user_ids)).all()}
        if user_ids
        else {}
    )
    result = []
    for a in approvals:
        resp = ApprovalResponse.model_validate(a)
        u = users.get(a.user_id)
        if u:
            resp.user = AuthorInfo(
                id=u.id,
                name=u.name,
                avatar_url=avatar_service.effective_avatar_url(u),
                is_agent=u.is_agent,
            )
        result.append(resp)
    return result
