from typing import Any, Dict
from fastapi import APIRouter, Depends, HTTPException, status

from services.auth.db import UserRepository, _to_user_response, get_user_repository
from services.auth.models import (
    AuthResponse,
    UserLoginRequest,
    UserResponse,
    UserSignupRequest,
    UserUpdateRequest,
)
from services.auth.security import (
    create_access_token,
    get_current_user,
    hash_password,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["Authentication"])


def _signup_user(body: UserSignupRequest, repo: UserRepository) -> Dict[str, Any]:
    hashed = hash_password(body.password)
    try:
        user = repo.create_user(
            email=body.email,
            hashed_password=hashed,
            name=body.name,
            country=body.country,
            business_name=body.business_name,
            business_niche=body.business_niche,
            customer_id=body.customer_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    token = create_access_token(
        subject=user["id"],
        customer_id=user["customer_id"],
        extra_claims={"email": user["email"]},
    )
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": user,
    }


@router.post("/signup", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
def signup(
    body: UserSignupRequest,
    repo: UserRepository = Depends(get_user_repository),
) -> Dict[str, Any]:
    return _signup_user(body, repo)


@router.post("/register", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
def register(
    body: UserSignupRequest,
    repo: UserRepository = Depends(get_user_repository),
) -> Dict[str, Any]:
    return _signup_user(body, repo)


@router.post("/login", response_model=AuthResponse)
def login(
    body: UserLoginRequest,
    repo: UserRepository = Depends(get_user_repository),
) -> Dict[str, Any]:
    raw_user = repo.get_raw_by_email(body.email)
    if not raw_user or not verify_password(body.password, raw_user["hashed_password"]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    user = _to_user_response(raw_user)
    assert user is not None
    token = create_access_token(
        subject=user["id"],
        customer_id=user["customer_id"],
        extra_claims={"email": user["email"]},
    )
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": user,
    }


@router.get("/me", response_model=UserResponse)
def get_me(current_user: Dict[str, Any] = Depends(get_current_user)) -> Dict[str, Any]:
    return current_user


@router.patch("/me", response_model=UserResponse)
def update_me(
    body: UserUpdateRequest,
    current_user: Dict[str, Any] = Depends(get_current_user),
    repo: UserRepository = Depends(get_user_repository),
) -> Dict[str, Any]:
    updates = body.model_dump(exclude_unset=True)
    updated = repo.update_user(current_user["id"], updates)
    if not updated:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    return updated
