"""The constants of docs/ML_PROTOCOL.md. Changing one changes the experiment: record it there."""

from __future__ import annotations

from datetime import UTC, datetime

DAY = 86_400
HORIZON_DAYS = 180
HORIZON = HORIZON_DAYS * DAY


def _utc(year: int, month: int) -> int:
    return int(datetime(year, month, 1, tzinfo=UTC).timestamp())


TRAIN_CUTOFFS = tuple(_utc(year, month) for year in (2022, 2023, 2024) for month in (6, 12))
TEST_CUTOFFS = (_utc(2025, 6), _utc(2025, 12), _utc(2026, 6))

# Hyper-parameter search: fit on the earlier cutoffs, score on the later ones.
CV_VALIDATION_CUTOFFS = TRAIN_CUTOFFS[-2:]
CV_FOLDS = 5

TOP_K = 20
MAX_FIX_FILES = 30  # a fix touching more files than this is a sweeping edit

MAX_CLONE_BYTES = 400 * 1024 * 1024
MIN_CANDIDATES = 60
MIN_FIXES = 100
FIX_LOOKBACK = 730 * DAY
MIN_HISTORY = 180 * DAY
MAX_CLOCK_LAG = 30 * DAY
MAX_LAGGING_SHARE = 0.01

SEED = 20261223
BOOTSTRAP_DRAWS = 10_000
