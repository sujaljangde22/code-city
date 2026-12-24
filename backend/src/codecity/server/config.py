"""Settings come from CODECITY_* variables, or from files of the same (lower case) name in
the directory named by CODECITY_SECRETS_DIR, so that secrets need not be in the environment."""

from __future__ import annotations

import os
from typing import Annotated, Any

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class DatabaseSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="CODECITY_", extra="ignore")

    database_url: SecretStr
    log_level: str = "INFO"


class ApiSettings(DatabaseSettings):
    host: str = "127.0.0.1"
    port: int = 8000
    client_hash_key: SecretStr = Field(min_length=32)

    trusted_proxy_hops: int = Field(default=0, ge=0, le=5)
    cors_origins: Annotated[tuple[str, ...], NoDecode] = ()

    submit_burst: int = Field(default=10, ge=1)
    submit_per_hour: int = Field(default=30, ge=1)
    max_queued_jobs: int = Field(default=50, ge=1)
    max_body_bytes: int = Field(default=4096, ge=512)

    max_streams: int = Field(default=500, ge=1)
    max_streams_per_client: int = Field(default=10, ge=1)
    ping_seconds: float = Field(default=15.0, gt=0)

    @field_validator("cors_origins", mode="before")
    @classmethod
    def _split_origins(cls, value: object) -> object:
        return tuple(o.strip() for o in value.split(",") if o.strip()) if isinstance(value, str) else value

    @field_validator("cors_origins")
    @classmethod
    def _exact_origins(cls, value: tuple[str, ...]) -> tuple[str, ...]:
        for origin in value:
            if "*" in origin or not origin.startswith(("https://", "http://localhost", "http://127.0.0.1")):
                raise ValueError("CORS origins must be exact https origins")
        return value


def load[S: DatabaseSettings](kind: type[S]) -> S:
    options: dict[str, Any] = {"_secrets_dir": os.environ.get("CODECITY_SECRETS_DIR")}
    return kind(**options)
