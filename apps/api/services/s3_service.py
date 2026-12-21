import hashlib
import os
import re
import threading
import time
from functools import lru_cache
from urllib.parse import urlsplit
import boto3
from botocore.client import Config
from botocore.exceptions import ClientError
from ..config import settings
from .redis_service import share_across_workers

_PRESIGN_GET_CACHE_MAX = 2048
_presign_get_cache: dict[tuple, tuple[float, str]] = {}
_presign_get_lock = threading.Lock()
_internal_presign_clients: dict[tuple, "object"] = {}


def _is_aws_s3() -> bool:
    """Check if using AWS S3 (vs MinIO/local). Controlled by S3_STORAGE env var."""
    return settings.s3_storage.lower() == "s3"


@lru_cache(maxsize=1)
def get_s3_client():
    """
    Shared S3 client (built once: boto3 clients are thread-safe, and building
    one costs tens of milliseconds on every HLS manifest and upload call).
    Uses AWS S3 when S3_STORAGE=s3, otherwise uses S3_ENDPOINT (MinIO/custom).
    """
    if _is_aws_s3():
        # Real AWS S3 - don't pass endpoint_url
        return boto3.client(
            "s3",
            aws_access_key_id=settings.s3_access_key,
            aws_secret_access_key=settings.s3_secret_key,
            region_name=settings.s3_region,
        )
    else:
        # MinIO or S3-compatible storage
        return boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint,
            aws_access_key_id=settings.s3_access_key,
            aws_secret_access_key=settings.s3_secret_key,
            region_name=settings.s3_region,
        )


# Presign clients are expensive to build (botocore service model loading) and
# comment/asset responses presign per attachment — cache one per endpoint+creds.
_presign_clients: dict[tuple, "object"] = {}


def _get_presign_client():
    """
    Client for generating presigned URLs. Uses s3_public_endpoint if set,
    so presigned URLs are accessible from the browser (e.g. localhost:9000
    instead of minio:9000 in Docker).
    """
    endpoint = settings.s3_public_endpoint or (
        None if _is_aws_s3() else settings.s3_endpoint
    )
    cache_key = (
        endpoint,
        settings.s3_access_key,
        settings.s3_secret_key,
        settings.s3_region,
    )
    cached = _presign_clients.get(cache_key)
    if cached is not None:
        return cached
    kwargs = {
        "aws_access_key_id": settings.s3_access_key,
        "aws_secret_access_key": settings.s3_secret_key,
        "region_name": settings.s3_region,
    }
    if endpoint:
        kwargs["endpoint_url"] = endpoint
        # Path-style (/<bucket>/<key>) so presigned URLs work on endpoints
        # without wildcard DNS — e.g. the all-in-one image serves them on the
        # app origin itself via an nginx route for the bucket path.
        # SigV4 is required: with the default SigV2 botocore uses for custom
        # endpoints, MinIO rejects download URLs whose
        # response-content-disposition value contains an ampersand.
        kwargs["config"] = Config(
            signature_version="s3v4", s3={"addressing_style": "path"}
        )
    else:
        kwargs["config"] = Config(signature_version="s3v4")
    client = boto3.client("s3", **kwargs)
    _presign_clients[cache_key] = client
    return client


def ensure_bucket_exists():
    """Create the S3 bucket if it does not exist. Called on app startup."""
    s3 = get_s3_client()
    try:
        s3.head_bucket(Bucket=settings.s3_bucket)
    except ClientError as e:
        error_code = e.response["Error"]["Code"]
        if error_code in ("404", "NoSuchBucket"):
            # For AWS S3 in non-us-east-1 regions, need LocationConstraint
            if _is_aws_s3() and settings.s3_region != "us-east-1":
                s3.create_bucket(
                    Bucket=settings.s3_bucket,
                    CreateBucketConfiguration={
                        "LocationConstraint": settings.s3_region
                    },
                )
            else:
                s3.create_bucket(Bucket=settings.s3_bucket)
        elif error_code == "403":
            # Bucket exists but we don't have access, or using wrong credentials
            # For AWS S3, bucket likely already exists - skip creation
            if _is_aws_s3():
                pass  # Assume bucket exists, will fail on actual operations if not
            else:
                raise
        else:
            raise

    # Set CORS for browser-based uploads (presigned PUT)
    if not _is_aws_s3():
        try:
            s3.put_bucket_cors(
                Bucket=settings.s3_bucket,
                CORSConfiguration={
                    "CORSRules": [
                        {
                            "AllowedHeaders": ["*"],
                            "AllowedMethods": ["GET", "PUT", "POST", "DELETE", "HEAD"],
                            "AllowedOrigins": [
                                settings.frontend_url,
                                "http://localhost:3000",
                            ],
                            "ExposeHeaders": [
                                "ETag",
                                "Content-Length",
                                "x-amz-request-id",
                            ],
                            "MaxAgeSeconds": 3600,
                        }
                    ]
                },
            )
        except ClientError:
            pass  # CORS config failed, non-critical

        try:
            s3.delete_bucket_policy(Bucket=settings.s3_bucket)
        except ClientError:
            pass


def generate_presigned_put_url(
    s3_key: str,
    content_type: str,
    expires_in: int = 3600,
    content_length: int | None = None,
) -> str:
    """Generate a presigned PUT URL for a direct single-request upload."""
    s3 = _get_presign_client()
    params: dict = {
        "Bucket": settings.s3_bucket,
        "Key": s3_key,
        "ContentType": content_type,
    }
    if content_length is not None:
        params["ContentLength"] = content_length
    return s3.generate_presigned_url(
        "put_object",
        Params=params,
        ExpiresIn=expires_in,
    )


def create_multipart_upload(s3_key: str, content_type: str) -> str:
    """Initiate a multipart upload and return the upload_id."""
    s3 = get_s3_client()
    response = s3.create_multipart_upload(
        Bucket=settings.s3_bucket,
        Key=s3_key,
        ContentType=content_type,
    )
    return response["UploadId"]


def presign_upload_part(
    s3_key: str, upload_id: str, part_number: int, expires_in: int = 3600
) -> str:
    """Return a presigned URL for uploading a single part."""
    s3 = _get_presign_client()
    return s3.generate_presigned_url(
        "upload_part",
        Params={
            "Bucket": settings.s3_bucket,
            "Key": s3_key,
            "UploadId": upload_id,
            "PartNumber": part_number,
        },
        ExpiresIn=expires_in,
    )


def complete_multipart_upload(s3_key: str, upload_id: str, parts: list[dict]) -> None:
    """Complete a multipart upload. `parts` is a list of {"PartNumber": int, "ETag": str}."""
    s3 = get_s3_client()
    s3.complete_multipart_upload(
        Bucket=settings.s3_bucket,
        Key=s3_key,
        UploadId=upload_id,
        MultipartUpload={"Parts": parts},
    )


def abort_multipart_upload(s3_key: str, upload_id: str) -> None:
    """Abort a multipart upload and clean up uploaded parts."""
    s3 = get_s3_client()
    s3.abort_multipart_upload(
        Bucket=settings.s3_bucket,
        Key=s3_key,
        UploadId=upload_id,
    )


def build_download_filename(display_name: str, source: str | None) -> str:
    """Return display_name with an extension appended from `source` if missing.

    `source` is an original upload filename or an S3 key — whichever is most
    authoritative for the file's real extension. If the display name already
    ends with that extension (case-insensitive), it is returned unchanged.
    """
    if not source:
        return display_name
    ext = os.path.splitext(source)[1]
    if not ext:
        return display_name
    if display_name.lower().endswith(ext.lower()):
        return display_name
    return f"{display_name}{ext}"


def _get_internal_presign_client():
    endpoint = None if _is_aws_s3() else settings.s3_endpoint
    cache_key = (
        endpoint,
        settings.s3_access_key,
        settings.s3_secret_key,
        settings.s3_region,
    )
    cached = _internal_presign_clients.get(cache_key)
    if cached is not None:
        return cached
    kwargs = {
        "aws_access_key_id": settings.s3_access_key,
        "aws_secret_access_key": settings.s3_secret_key,
        "region_name": settings.s3_region,
    }
    if endpoint:
        kwargs["endpoint_url"] = endpoint
        kwargs["config"] = Config(
            signature_version="s3v4", s3={"addressing_style": "path"}
        )
    else:
        kwargs["config"] = Config(signature_version="s3v4")
    client = boto3.client("s3", **kwargs)
    _internal_presign_clients[cache_key] = client
    return client


def is_local_minio() -> bool:
    return (
        not _is_aws_s3()
        and (settings.s3_endpoint or "").rstrip("/") == "http://127.0.0.1:9000"
    )


def generate_internal_presigned_get_path(s3_key: str, expires_in: int = 120) -> str:
    s3 = _get_internal_presign_client()
    url = s3.generate_presigned_url(
        "get_object",
        Params={"Bucket": settings.s3_bucket, "Key": s3_key},
        ExpiresIn=expires_in,
    )
    parts = urlsplit(url)
    return f"/_internal_s3{parts.path}?{parts.query}"


def generate_presigned_get_url(
    s3_key: str, expires_in: int = 3600, download_filename: str | None = None
) -> str:
    cache_ttl = min(1800, expires_in // 2)
    cache_key = (
        settings.s3_storage,
        settings.s3_bucket,
        settings.s3_public_endpoint,
        settings.s3_endpoint,
        settings.s3_access_key,
        settings.s3_secret_key,
        settings.s3_region,
        s3_key,
        expires_in,
        download_filename,
    )
    now = time.time()
    if cache_ttl >= 15:
        with _presign_get_lock:
            hit = _presign_get_cache.get(cache_key)
            if hit is not None and hit[0] > now:
                return hit[1]

    s3 = _get_presign_client()
    params: dict = {"Bucket": settings.s3_bucket, "Key": s3_key}
    if download_filename:
        safe_name = re.sub(r"[\x00-\x1f\x7f]", "", download_filename)
        safe_name = safe_name.replace("\\", "\\\\").replace('"', '\\"')
        params["ResponseContentDisposition"] = f'attachment; filename="{safe_name}"'
    url = s3.generate_presigned_url(
        "get_object",
        Params=params,
        ExpiresIn=expires_in,
    )

    if cache_ttl >= 15:
        digest = hashlib.sha256(repr(cache_key).encode()).hexdigest()
        expires_at, url = share_across_workers(f"presign:{digest}", url, now + cache_ttl)
        with _presign_get_lock:
            if len(_presign_get_cache) >= _PRESIGN_GET_CACHE_MAX:
                expired = [k for k, (exp, _) in _presign_get_cache.items() if exp <= now]
                for k in expired:
                    del _presign_get_cache[k]
                if len(_presign_get_cache) >= _PRESIGN_GET_CACHE_MAX:
                    _presign_get_cache.clear()
            _presign_get_cache[cache_key] = (expires_at, url)

    return url


def put_object(
    s3_key: str,
    body: bytes,
    content_type: str | None = None,
    cache_control: str | None = None,
) -> None:
    """Upload a small object directly (for processed files like thumbnails)."""
    s3 = get_s3_client()
    kwargs = {"Bucket": settings.s3_bucket, "Key": s3_key, "Body": body}
    if content_type:
        kwargs["ContentType"] = content_type
    if cache_control:
        kwargs["CacheControl"] = cache_control
    s3.put_object(**kwargs)


def delete_object(s3_key: str) -> None:
    s3 = get_s3_client()
    s3.delete_object(Bucket=settings.s3_bucket, Key=s3_key)


def delete_prefix(prefix: str) -> int:
    """Permanently delete every object under prefix. Returns count deleted."""
    if not prefix or prefix.strip("/") in ("", "raw", "processed"):
        raise ValueError(f"refusing to delete overly broad prefix: {prefix!r}")
    s3 = get_s3_client()
    deleted = 0
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=settings.s3_bucket, Prefix=prefix):
        contents = page.get("Contents") or []
        if not contents:
            continue
        s3.delete_objects(
            Bucket=settings.s3_bucket,
            Delete={"Objects": [{"Key": o["Key"]} for o in contents]},
        )
        deleted += len(contents)
    return deleted
