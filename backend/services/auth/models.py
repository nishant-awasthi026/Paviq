from datetime import datetime, timezone
from typing import Optional
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


def _strip_required(value: str, field_name: str) -> str:
    cleaned = (value or "").strip()
    if not cleaned:
        raise ValueError(f"{field_name} cannot be empty")
    return cleaned


def _strip_optional(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned if cleaned else None


class UserDocument(BaseModel):
    """MongoDB document schema for the `users` collection."""

    model_config = ConfigDict(populate_by_name=True)

    id: str = Field(..., alias="_id")
    email: EmailStr
    hashed_password: str
    name: str = Field(..., min_length=1, max_length=120)
    business_name: Optional[str] = Field(default=None, max_length=150)
    business_niche: Optional[str] = Field(default=None, max_length=150)
    country: str = Field(..., min_length=1, max_length=100)
    customer_id: str
    is_active: bool = True
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    updated_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())


class UserSignupRequest(BaseModel):
    """Customer signup payload."""

    email: EmailStr
    password: str = Field(..., min_length=6, max_length=128)
    name: str = Field(..., min_length=1, max_length=120)
    business_name: Optional[str] = Field(default=None, max_length=150)
    business_niche: Optional[str] = Field(default=None, max_length=150)
    country: str = Field(..., min_length=1, max_length=100)
    customer_id: Optional[str] = Field(default=None, max_length=64)

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        return _strip_required(v, "name")

    @field_validator("country")
    @classmethod
    def validate_country(cls, v: str) -> str:
        return _strip_required(v, "country")

    @field_validator("business_name", "business_niche")
    @classmethod
    def validate_optional_fields(cls, v: Optional[str]) -> Optional[str]:
        return _strip_optional(v)


class UserLoginRequest(BaseModel):
    """Customer login payload."""

    email: EmailStr
    password: str = Field(..., min_length=1)


class UserUpdateRequest(BaseModel):
    """Editable profile fields for an authenticated customer."""

    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    business_name: Optional[str] = Field(default=None, max_length=150)
    business_niche: Optional[str] = Field(default=None, max_length=150)
    country: Optional[str] = Field(default=None, min_length=1, max_length=100)

    @field_validator("name", "country")
    @classmethod
    def validate_non_empty_if_set(cls, v: Optional[str], info: object) -> Optional[str]:
        if v is None:
            return None
        return _strip_required(v, getattr(info, "field_name", "field"))

    @field_validator("business_name", "business_niche")
    @classmethod
    def validate_opt(cls, v: Optional[str]) -> Optional[str]:
        return _strip_optional(v)


class UserResponse(BaseModel):
    """Public user representation returned by API endpoints (never includes password)."""

    id: str
    email: EmailStr
    name: str
    business_name: Optional[str] = None
    business_niche: Optional[str] = None
    country: str
    customer_id: str
    is_active: bool = True
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class AuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserResponse
