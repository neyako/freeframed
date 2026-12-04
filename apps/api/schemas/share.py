from pydantic import BaseModel, field_validator, model_validator
import uuid
from datetime import datetime
from typing import Optional, TypeAlias
from ..models.share import SharePermission, ShareVisibility


_ShareLinkStateValue: TypeAlias = (
    SharePermission
    | ShareVisibility
    | str
    | bool
)


class ShareLinkCreate(BaseModel):
    permission: SharePermission = SharePermission.view
    visibility: ShareVisibility = ShareVisibility.public
    expires_at: Optional[datetime] = None
    password: Optional[str] = None
    allow_download: bool = False
    title: Optional[str] = None
    description: Optional[str] = None
    show_versions: bool = True
    show_watermark: bool = False

    @model_validator(mode="after")
    def validate_resulting_state(self) -> "ShareLinkCreate":
        if self.show_watermark and self.allow_download:
            raise ValueError("Watermarked shares cannot allow downloads")
        return self


class ShareLinkResponse(BaseModel):
    id: uuid.UUID
    asset_id: Optional[uuid.UUID] = None
    folder_id: Optional[uuid.UUID] = None
    token: str
    title: str
    description: Optional[str] = None
    is_enabled: bool
    permission: SharePermission
    visibility: ShareVisibility = ShareVisibility.public
    allow_download: bool
    show_versions: bool
    show_watermark: bool
    appearance: Optional[dict] = None
    expires_at: Optional[datetime] = None
    created_at: datetime
    has_password: bool = False
    model_config = {"from_attributes": True}


class ShareLinkValidateResponse(BaseModel):
    asset_id: Optional[uuid.UUID] = None
    folder_id: Optional[uuid.UUID] = None
    folder_name: Optional[str] = None
    title: Optional[str] = None
    description: Optional[str] = None
    permission: SharePermission = SharePermission.view
    allow_download: bool = False
    show_versions: bool = True
    show_watermark: bool = False
    appearance: Optional[dict] = None
    visibility: ShareVisibility = ShareVisibility.public
    requires_password: bool
    requires_auth: bool = False  # True when visibility=secure and user not authenticated
    created_by_name: Optional[str] = None
    viewer_name: Optional[str] = None  # Logged-in user's name (if authenticated)
    viewer_email: Optional[str] = None  # Logged-in user's email (if authenticated)
    asset: Optional[dict] = None  # Full asset details for asset shares
    share_session: Optional[str] = None  # Session token for password-protected links
    internal_url: Optional[str] = None  # Editor-viewport path when viewer has internal access


class ShareLinkUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    permission: Optional[SharePermission] = None
    visibility: Optional[ShareVisibility] = None
    is_enabled: Optional[bool] = None
    show_versions: Optional[bool] = None
    show_watermark: Optional[bool] = None
    password: Optional[str] = None
    expires_at: Optional[datetime] = None
    allow_download: Optional[bool] = None

    @field_validator(
        "permission",
        "title",
        "visibility",
        "is_enabled",
        "show_versions",
        "show_watermark",
        "allow_download",
        mode="before",
    )
    @classmethod
    def reject_explicit_null(
        cls,
        value: _ShareLinkStateValue | None,
    ) -> _ShareLinkStateValue:
        if value is None:
            raise ValueError("Field cannot be null")
        return value


class FolderShareAssetItem(BaseModel):
    id: uuid.UUID
    name: str
    asset_type: str
    thumbnail_url: Optional[str] = None
    file_size: Optional[int] = None
    duration_seconds: Optional[float] = None
    comment_count: int = 0
    created_by_name: Optional[str] = None
    created_at: datetime


class FolderShareSubfolder(BaseModel):
    id: uuid.UUID
    name: str
    item_count: int = 0
    thumbnail_urls: list[str] = []


class FolderShareAssetsResponse(BaseModel):
    assets: list[FolderShareAssetItem]
    subfolders: list[FolderShareSubfolder]
    total: int
    page: int
    per_page: int
    subfolders_total: int = 0
    subfolder_page: int = 1
    subfolder_per_page: int = 500
    has_more_subfolders: bool = False
