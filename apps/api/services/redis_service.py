import redis
from typing import Optional
from ..config import settings

# Redis client
_redis_client: Optional[redis.Redis] = None


def get_redis() -> redis.Redis:
    """Get Redis client singleton."""
    global _redis_client
    if _redis_client is None:
        _redis_client = redis.from_url(
            settings.redis_url,
            decode_responses=True,
            socket_connect_timeout=2,
            socket_timeout=2,
        )
    return _redis_client


def share_across_workers(key: str, value: str, expires_at: float) -> tuple[float, str]:
    try:
        stored = get_redis().set(key, f"{expires_at} {value}", nx=True, get=True, exat=int(expires_at))
    except redis.RedisError:
        return expires_at, value
    if not stored:
        return expires_at, value
    stored_expiry, _, stored_value = stored.partition(" ")
    return float(stored_expiry), stored_value


PASSWORD_RESET_PREFIX = "pwreset:"
PASSWORD_RESET_EXPIRY_SECONDS = 3600


def store_password_reset_token(token: str, user_id: str) -> None:
    r = get_redis()
    key = f"{PASSWORD_RESET_PREFIX}{token}"
    r.setex(key, PASSWORD_RESET_EXPIRY_SECONDS, user_id)


def get_user_id_from_password_reset_token(token: str) -> Optional[str]:
    r = get_redis()
    key = f"{PASSWORD_RESET_PREFIX}{token}"
    return r.get(key)


def delete_password_reset_token(token: str) -> None:
    r = get_redis()
    key = f"{PASSWORD_RESET_PREFIX}{token}"
    r.delete(key)


# ── IP-based rate limiting ────────────────────────────────────────────────────

RATE_LIMIT_PREFIX = "rl:"


def check_rate_limit(
    ip: str,
    action: str,
    max_requests: int,
    window_seconds: int,
) -> tuple[bool, int]:
    """
    Check if an IP has exceeded the rate limit for a given action.
    Returns (allowed, remaining_seconds_until_reset).
    Uses a simple counter with TTL in Redis. Fails open if Redis is unavailable.
    """
    try:
        r = get_redis()
        key = f"{RATE_LIMIT_PREFIX}{action}:{ip}"
        current = r.get(key)

        if current is not None and int(current) >= max_requests:
            ttl = r.ttl(key)
            return False, max(ttl, 1)

        pipe = r.pipeline()
        pipe.incr(key)
        pipe.expire(key, window_seconds, nx=True)
        pipe.execute()
        return True, 0
    except Exception:
        # Fail open — allow the request if Redis is unavailable
        return True, 0


# ── Share link password sessions ──────────────────────────────────────────────

SHARE_SESSION_PREFIX = "share_session:"
SHARE_SESSION_EXPIRY_SECONDS = 3600  # 1 hour


def create_share_session(token: str, session_id: str) -> None:
    """Store a session after successful password verification."""
    r = get_redis()
    key = f"{SHARE_SESSION_PREFIX}{token}:{session_id}"
    r.setex(key, SHARE_SESSION_EXPIRY_SECONDS, "1")


def verify_share_session(token: str, session_id: str) -> bool:
    """Check if a valid password session exists for this share link."""
    r = get_redis()
    key = f"{SHARE_SESSION_PREFIX}{token}:{session_id}"
    return r.exists(key) > 0
