from collections import OrderedDict
import hashlib
import logging
import posixpath
import threading
import time
from datetime import datetime, timedelta, timezone
import uuid

from jose import jwt, JWTError
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import RedirectResponse, Response
from sqlalchemy.orm import Session

from ..config import settings
from ..database import SessionLocal
from ..models.asset import Asset, AssetVersion, MediaFile
from ..models.user import User, UserStatus
from ..services.auth_service import decode_token, get_user_by_id
from ..services.permissions import require_asset_access, validate_asset_in_share, validate_share_link_with_session
from ..services.s3_service import (
    generate_internal_presigned_get_path,
    generate_presigned_get_url,
    get_s3_client,
    is_local_minio,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/stream", tags=["streaming"])

_HLS_AUTH_CACHE_TTL = 15.0
_HLS_AUTH_CACHE_MAX = 2048
_hls_auth_cache: dict[str, tuple[float, str]] = {}
_hls_auth_lock = threading.Lock()

_MANIFEST_CACHE_MAX = 256
_manifest_cache: OrderedDict[str, str] = OrderedDict()
_manifest_cache_lock = threading.Lock()


def create_hls_token(
    s3_prefix: str,
    asset_id: uuid.UUID,
    version_id: uuid.UUID,
    expires_hours: int = 24,
    user_id: uuid.UUID | None = None,
    share_token: str | None = None,
    share_session: str | None = None,
) -> str:
    payload = {
        "sub": "hls",
        "pfx": s3_prefix,
        "asset_id": str(asset_id),
        "version_id": str(version_id),
        "ctx": "share" if share_token else "asset",
        "exp": datetime.now(timezone.utc) + timedelta(hours=expires_hours),
    }
    if user_id:
        payload["user_id"] = str(user_id)
    if share_token:
        payload["share_token"] = share_token
    if share_session:
        payload["share_session"] = share_session
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def _verify_hls_token(token: str) -> dict:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
        if payload.get("sub") != "hls":
            raise HTTPException(status_code=403, detail="Invalid token type")
        for key in ("pfx", "asset_id", "version_id", "ctx"):
            if not payload.get(key):
                raise HTTPException(status_code=403, detail="Invalid HLS token")
        return payload
    except JWTError:
        raise HTTPException(status_code=401, detail="Invalid or expired token")


def _load_hls_media(db: Session, payload: dict) -> tuple[Asset, MediaFile]:
    try:
        asset_id = uuid.UUID(payload["asset_id"])
        version_id = uuid.UUID(payload["version_id"])
    except (KeyError, ValueError):
        raise HTTPException(status_code=403, detail="Invalid HLS token")

    row = (
        db.query(Asset, MediaFile)
        .join(AssetVersion, AssetVersion.asset_id == Asset.id)
        .join(MediaFile, MediaFile.version_id == AssetVersion.id)
        .filter(
            Asset.id == asset_id,
            Asset.deleted_at.is_(None),
            AssetVersion.id == version_id,
            AssetVersion.deleted_at.is_(None),
            MediaFile.s3_key_processed == payload["pfx"],
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Media file not found")
    return row[0], row[1]


def _extract_request_user(db: Session, request: Request | None) -> User | None:
    if request is None:
        return None
    raw_token: str | None = None
    auth_header = request.headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        raw_token = auth_header[7:].strip() or None
    if not raw_token:
        raw_token = request.cookies.get("ff_access")
    if not raw_token:
        return None
    decoded = decode_token(raw_token)
    if not decoded or decoded.get("type") != "access":
        return None
    try:
        user_id = uuid.UUID(decoded["sub"])
    except (KeyError, ValueError):
        return None
    user = get_user_by_id(db, user_id)
    if not user or user.status == UserStatus.deactivated:
        return None
    return user


def _payload_user(db: Session, payload: dict, current_user: User | None) -> User | None:
    if current_user:
        return current_user
    user_id = payload.get("user_id")
    if not user_id:
        return None
    try:
        return get_user_by_id(db, uuid.UUID(user_id))
    except ValueError:
        return None


def _revalidate_hls_token(db: Session, payload: dict, current_user: User | None) -> str:
    asset, _ = _load_hls_media(db, payload)
    if payload["ctx"] == "share":
        share_token = payload.get("share_token")
        if not share_token:
            raise HTTPException(status_code=403, detail="Invalid HLS token")
        link = validate_share_link_with_session(
            db,
            share_token,
            share_session=payload.get("share_session"),
            current_user=_payload_user(db, payload, current_user),
        )
        validate_asset_in_share(db, link, asset)
        return payload["pfx"]

    user = _payload_user(db, payload, current_user)
    if not user:
        raise HTTPException(status_code=401, detail="Not authenticated")
    require_asset_access(db, asset, user)
    return payload["pfx"]


def _auth_cache_key(token: str, request: Request | None) -> str:
    auth_part = ""
    if request is not None:
        auth_part = request.headers.get("authorization", "") or request.cookies.get("ff_access", "")
    return hashlib.sha256(f"{token}\0{auth_part}".encode("utf-8")).hexdigest()


def _authorize_hls_request(token: str, payload: dict, request: Request | None, *, allow_cache: bool) -> str:
    cache_key = _auth_cache_key(token, request)
    now = time.monotonic()
    if allow_cache:
        with _hls_auth_lock:
            hit = _hls_auth_cache.get(cache_key)
            if hit is not None and hit[0] > now:
                return hit[1]

    db = SessionLocal()
    try:
        current_user = _extract_request_user(db, request)
        s3_prefix = _revalidate_hls_token(db, payload, current_user)
    finally:
        db.close()

    with _hls_auth_lock:
        if len(_hls_auth_cache) >= _HLS_AUTH_CACHE_MAX:
            expired = [k for k, (exp, _) in _hls_auth_cache.items() if exp <= now]
            for k in expired:
                del _hls_auth_cache[k]
            if len(_hls_auth_cache) >= _HLS_AUTH_CACHE_MAX:
                _hls_auth_cache.clear()
        _hls_auth_cache[cache_key] = (now + _HLS_AUTH_CACHE_TTL, s3_prefix)

    return s3_prefix


def _fetch_manifest(s3_key: str) -> str:
    with _manifest_cache_lock:
        cached = _manifest_cache.get(s3_key)
        if cached is not None:
            _manifest_cache.move_to_end(s3_key)
            return cached

    s3 = get_s3_client()
    try:
        obj = s3.get_object(Bucket=settings.s3_bucket, Key=s3_key)
        content = obj["Body"].read().decode("utf-8")
    except s3.exceptions.NoSuchKey:
        raise HTTPException(status_code=404, detail="Manifest not found")
    except Exception as e:
        logger.error("Failed to fetch HLS manifest %s: %s", s3_key, e)
        raise HTTPException(status_code=404, detail="Manifest not found")

    with _manifest_cache_lock:
        _manifest_cache[s3_key] = content
        _manifest_cache.move_to_end(s3_key)
        while len(_manifest_cache) > _MANIFEST_CACHE_MAX:
            _manifest_cache.popitem(last=False)

    return content


def _rewrite_manifest(content: str, token: str) -> str:
    lines = content.split("\n")
    result = []

    for line in lines:
        stripped = line.strip()

        if not stripped or stripped.startswith("#"):
            result.append(line)
            continue

        if stripped.endswith((".m3u8", ".ts")):
            result.append(f"{stripped}?token={token}")
        else:
            result.append(line)

    return "\n".join(result)


@router.get("/hls/{path:path}")
def hls_proxy(
    path: str,
    token: str = Query(...),
    request: Request = None,
):
    payload = _verify_hls_token(token)

    if not path.endswith((".m3u8", ".ts")):
        raise HTTPException(status_code=400, detail="Only HLS manifests and segments are proxied")

    normalised = posixpath.normpath(path)
    if normalised.startswith("..") or normalised.startswith("/"):
        raise HTTPException(status_code=400, detail="Invalid path")

    is_segment = normalised.endswith(".ts")
    s3_prefix = _authorize_hls_request(token, payload, request, allow_cache=is_segment)

    s3_key = f"{s3_prefix}/{normalised}"
    if not s3_key.startswith(s3_prefix + "/"):
        raise HTTPException(status_code=400, detail="Invalid path")

    if is_segment:
        if request is not None and request.headers.get("x-use-accel") == "1" and is_local_minio():
            return Response(
                status_code=200,
                headers={
                    "X-Accel-Redirect": generate_internal_presigned_get_path(s3_key, expires_in=120),
                    "Cache-Control": "private, max-age=3600",
                },
            )
        return RedirectResponse(generate_presigned_get_url(s3_key, expires_in=60), status_code=307)

    content = _fetch_manifest(s3_key)
    rewritten = _rewrite_manifest(content, token)

    return Response(
        content=rewritten,
        media_type="application/vnd.apple.mpegurl",
        headers={"Cache-Control": "no-cache"},
    )
