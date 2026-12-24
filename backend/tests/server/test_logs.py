from __future__ import annotations

import json
import logging

from codecity.server.logs import JsonFormatter, event


def test_logs_are_json_and_leave_out_exception_texts(caplog) -> None:
    logger = logging.getLogger("codecity.test")
    try:
        raise ValueError("a private text from 192.0.2.1")
    except ValueError as exc:
        with caplog.at_level(logging.INFO):
            event(logger, "something_failed", level=logging.ERROR, exc=exc, job="j1", ms={"clone": 3})
    line = JsonFormatter().format(caplog.records[0])
    entry = json.loads(line)
    assert entry["event"] == "something_failed"
    assert (entry["level"], entry["job"], entry["ms"]) == ("error", "j1", {"clone": 3})
    assert entry["error"].startswith("ValueError at test_logs.py:")
    assert "private text" not in line
    assert "192.0.2.1" not in line
