"""Why a job can end early. Expected failures use the engine's AnalysisError."""

from __future__ import annotations

from codecity.engine.model import AnalysisError


class Interrupted(Exception):
    """The job must stop now although nothing is wrong with the repository."""


class LeaseLost(Interrupted):
    """Another worker may own the job already, so nothing more may be written."""


class ShuttingDown(Interrupted):
    """This worker is stopping; the job goes back to the queue."""


def network_error() -> AnalysisError:
    return AnalysisError("internal", "GitHub could not be reached.", retryable=True)
