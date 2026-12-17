"""
Authentication & Authorization utilities for MedIntel.
- Issues and verifies signed HS256 JWT tokens via PyJWT.
- Preserves backward-compatible `get_token_payload` / `require_roles` for legacy routes.
- Provides strict `get_current_user` and `require_authenticated_roles` dependencies
  for protected patient data endpoints.
"""
from datetime import datetime, timedelta, timezone
from typing import Optional, List
import jwt
from jwt import InvalidTokenError
from passlib.context import CryptContext
from fastapi import HTTPException, status, Depends
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session

import bcrypt
if not hasattr(bcrypt, "__about__"):
    bcrypt.__about__ = type("About", (object,), {"__version__": getattr(bcrypt, "__version__", "4.0.0")})

from app.config import settings
from app.db.session import get_db

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

# OAuth2 scheme kept for compatibility — auto_error=False so legacy open routes still work
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)

ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24  # 24 hours

# Legacy fallback payload for unauthenticated calls to legacy open routes
DEFAULT_PAYLOAD = {
    "sub": "admin@medintel.gov",
    "role": "admin",
    "user_id": "system-admin",
}


def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        return pwd_context.verify(plain_password, hashed_password)
    except Exception:
        return False  # Fail closed — never grant access on error


def get_password_hash(password: str) -> str:
    return pwd_context.hash(password)


def create_access_token(data: dict, expires_delta: Optional[timedelta] = None) -> str:
    """Create a signed JWT access token."""
    to_encode = data.copy()
    now = datetime.now(timezone.utc)
    expire = now + (expires_delta or timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES))
    to_encode.update({"exp": expire, "iat": now, "type": "access"})
    return jwt.encode(to_encode, settings.secret_key, algorithm=ALGORITHM)


def create_refresh_token(data: dict) -> str:
    """Create a signed JWT refresh token."""
    to_encode = data.copy()
    now = datetime.now(timezone.utc)
    expire = now + timedelta(days=7)
    to_encode.update({"exp": expire, "iat": now, "type": "refresh"})
    return jwt.encode(to_encode, settings.secret_key, algorithm=ALGORITHM)


def decode_access_token(token: Optional[str]) -> Optional[dict]:
    """Verify and decode a JWT access token; returns None if missing or invalid."""
    if not token or token == "medintel-open-access-token":
        return None
    try:
        payload = jwt.decode(token, settings.secret_key, algorithms=[ALGORITHM])
        return payload
    except InvalidTokenError:
        return None


def get_token_payload(token: Optional[str] = Depends(oauth2_scheme)) -> dict:
    """Decode Bearer token if present; falls back to default payload for legacy open routes."""
    decoded = decode_access_token(token)
    if decoded:
        return decoded
    return DEFAULT_PAYLOAD


def require_roles(allowed_roles: List[str]):
    """Role checker compatible with legacy open routes; verifies JWT when provided."""
    def role_checker(token: Optional[str] = Depends(oauth2_scheme)) -> dict:
        decoded = decode_access_token(token)
        if decoded:
            if decoded.get("role") not in allowed_roles:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Insufficient permissions",
                )
            return decoded
        return DEFAULT_PAYLOAD
    return role_checker


def get_current_user(
    token: Optional[str] = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
):
    """
    Strict authentication dependency for protected patient-data endpoints.
    Requires a valid signed JWT belonging to an active user in the database.
    """
    from app.db.models import User

    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please log in.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    payload = decode_access_token(token)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    user_id = payload.get("user_id")
    email = payload.get("sub")
    user = None
    if user_id and user_id != "system-admin":
        user = db.query(User).filter(User.id == user_id).first()
    if not user and email:
        user = db.query(User).filter(User.email == email).first()

    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authenticated user account not found or inactive.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def require_authenticated_roles(allowed_roles: List[str]):
    """Strict role-based dependency backed by verified JWT + active database user."""
    def checker(current_user=Depends(get_current_user)):
        if current_user.role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have permission to perform this action.",
            )
        return current_user
    return checker
