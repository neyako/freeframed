from fastapi import APIRouter, Query, HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
import uuid
from typing import Optional
from ..database import SessionLocal
from ..services.auth_service import decode_token, get_user_by_id
from ..models.user import UserStatus
from ..services.event_service import event_stream
from ..models.project import ProjectRole
from ..services.permissions import require_project_role

router = APIRouter(prefix="/events", tags=["events"])


def _may_still_listen(project_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    db = SessionLocal()
    try:
        user = get_user_by_id(db, user_id)
        if not user or user.status == UserStatus.deactivated:
            return False
        try:
            require_project_role(db, project_id, user, ProjectRole.editor)
        except HTTPException:
            return False
        return True
    finally:
        db.close()


def _authenticate_listener(
    project_id: uuid.UUID,
    auth_header: str,
    access_cookie: Optional[str],
    query_token: Optional[str],
) -> uuid.UUID:
    raw_token: Optional[str] = None
    if auth_header.lower().startswith("bearer "):
        raw_token = auth_header[7:].strip() or None
    if not raw_token:
        raw_token = access_cookie or query_token

    if not raw_token:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authenticated")

    payload = decode_token(raw_token)
    if not payload or payload.get("type") != "access":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authenticated")

    try:
        user_id = uuid.UUID(payload["sub"])
    except (KeyError, ValueError):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authenticated")

    db = SessionLocal()
    try:
        user = get_user_by_id(db, user_id)
        if not user or user.status == UserStatus.deactivated:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authenticated")
        require_project_role(db, project_id, user, ProjectRole.editor)
        return user.id
    finally:
        db.close()


@router.get("/{project_id}")
async def stream_events(
    project_id: uuid.UUID,
    request: Request,
    token: Optional[str] = Query(None),
):
    user_id = await run_in_threadpool(
        _authenticate_listener,
        project_id,
        request.headers.get("authorization", ""),
        request.cookies.get("ff_access"),
        token,
    )

    async def still_allowed() -> bool:
        return await run_in_threadpool(_may_still_listen, project_id, user_id)

    return StreamingResponse(
        event_stream(str(project_id), still_allowed),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "Content-Encoding": "identity",
            "X-Accel-Buffering": "no",
        },
    )
