"""Runs the API: `python -m codecity.server`."""

from __future__ import annotations

import uvicorn
from fastapi import FastAPI

from codecity.server import logs
from codecity.server.app import create_app
from codecity.server.config import ApiSettings, load


def http_server(app: FastAPI, *, host: str, port: int) -> uvicorn.Server:
    return uvicorn.Server(
        uvicorn.Config(
            app,
            host=host,
            port=port,
            log_config=None,
            access_log=False,  # it would log addresses
            proxy_headers=False,  # forwarded addresses are handled in clients.py, for a known number of hops
            server_header=False,
            # Open event streams would otherwise hold up a restart; browsers reconnect and resume.
            timeout_graceful_shutdown=3,
        )
    )


def main() -> None:
    settings = load(ApiSettings)
    logs.configure(settings.log_level)
    http_server(create_app(settings), host=settings.host, port=settings.port).run()


if __name__ == "__main__":
    main()
