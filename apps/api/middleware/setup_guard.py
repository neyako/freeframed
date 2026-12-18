from fastapi.concurrency import run_in_threadpool
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

_setup_complete = False

EXEMPT_PREFIXES = (
    "/setup",
    "/health",
    "/docs",
    "/redoc",
    "/openapi.json",
    "/workspace",
    "/share/",
)


def _check_has_superadmin() -> bool:
    from ..database import SessionLocal
    from ..models.user import User

    db = SessionLocal()
    try:
        return (
            db.query(User)
            .filter(User.is_superadmin == True, User.deleted_at.is_(None))
            .first()
            is not None
        )
    finally:
        db.close()


class SetupGuardMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        global _setup_complete

        if _setup_complete or scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        if any(path.startswith(prefix) for prefix in EXEMPT_PREFIXES):
            await self.app(scope, receive, send)
            return

        try:
            has_admin = await run_in_threadpool(_check_has_superadmin)
            if has_admin:
                _setup_complete = True
                await self.app(scope, receive, send)
                return
        except Exception:
            await self.app(scope, receive, send)
            return

        response = JSONResponse(
            status_code=503,
            content={
                "detail": "freeframed is not set up yet. Please complete initial setup.",
                "needs_setup": True,
            },
        )
        await response(scope, receive, send)
