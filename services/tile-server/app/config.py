"""Runtime configuration, read from environment variables."""

import os
from dataclasses import dataclass, field


def _list(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


@dataclass(frozen=True)
class Settings:
    s3_endpoint: str = field(
        default_factory=lambda: os.getenv("S3_ENDPOINT", "http://localhost:8333")
    )
    s3_access_key: str = field(default_factory=lambda: os.getenv("S3_ACCESS_KEY", ""))
    s3_secret_key: str = field(default_factory=lambda: os.getenv("S3_SECRET_KEY", ""))
    s3_region: str = field(default_factory=lambda: os.getenv("S3_REGION", "us-east-1"))
    bucket: str = field(default_factory=lambda: os.getenv("S3_BUCKET", "wsi"))
    slides_prefix: str = field(default_factory=lambda: os.getenv("SLIDES_PREFIX", "slides"))
    annotations_prefix: str = field(
        default_factory=lambda: os.getenv("ANNOTATIONS_PREFIX", "annotations")
    )
    cors_origins: list[str] = field(
        default_factory=lambda: _list(os.getenv("CORS_ORIGINS", "http://localhost:5173"))
    )
    # login (see app/auth.py); empty values mean nobody can log in
    auth_username: str = field(default_factory=lambda: os.getenv("AUTH_USERNAME", "admin"))
    auth_password_hash: str = field(default_factory=lambda: os.getenv("AUTH_PASSWORD_HASH", ""))
    session_secret: str = field(default_factory=lambda: os.getenv("SESSION_SECRET", ""))
    cookie_secure: bool = field(
        default_factory=lambda: os.getenv("COOKIE_SECURE", "false").lower() == "true"
    )
    slide_cache_size: int = field(default_factory=lambda: int(os.getenv("SLIDE_CACHE_SIZE", "8")))
    jpeg_quality: int = field(default_factory=lambda: int(os.getenv("JPEG_QUALITY", "90")))
    # local vision model for "Explain region" (app/explain.py)
    ollama_url: str = field(
        default_factory=lambda: os.getenv("OLLAMA_URL", "http://localhost:11434")
    )
    ollama_model: str = field(default_factory=lambda: os.getenv("OLLAMA_MODEL", "qwen2.5vl:3b"))

    @property
    def storage_options(self) -> dict:
        """fsspec/s3fs options. Also handed to wsidicom so it can read DICOM files from S3."""
        return {
            "key": self.s3_access_key,
            "secret": self.s3_secret_key,
            "client_kwargs": {"endpoint_url": self.s3_endpoint, "region_name": self.s3_region},
        }


def get_settings() -> Settings:
    return Settings()
