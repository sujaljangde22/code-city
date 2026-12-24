"""Connection settings shared by the API and the worker."""

from __future__ import annotations

from datetime import timedelta

from psycopg.conninfo import make_conninfo

JOBS_CHANNEL = "codecity_jobs"
EVENTS_CHANNEL = "codecity_events"

# One turn at the worker. A job waits one for each recent job of the same client, but only while
# others are waiting too.
TURN = timedelta(minutes=10)

_LIMITS = "-c statement_timeout=30s -c lock_timeout=10s -c idle_in_transaction_session_timeout=30s"


def conninfo(url: str, application: str) -> str:
    """Bounded statements and keepalives: a dead peer is noticed in about 30 s, not 2 hours."""
    return make_conninfo(
        url,
        application_name=application,
        options=_LIMITS,
        connect_timeout=5,
        keepalives_idle=15,
        keepalives_interval=5,
        keepalives_count=3,
    )
