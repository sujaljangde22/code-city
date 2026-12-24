"""Submits a repository like the page does and prints when each thing arrived.

    python bench_pipeline.py http://127.0.0.1:8080 pallets/flask

Every chunk and the finished city are downloaded, as a browser would.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).parents[1]))

from server.live import read_events


def main(base: str, repo: str) -> None:
    marks: dict[str, float] = {}
    chunks = 0
    started = time.monotonic()

    def mark(name: str) -> None:
        marks.setdefault(name, time.monotonic() - started)

    with httpx.Client(base_url=base, timeout=900) as http, httpx.Client(base_url=base) as downloads:
        response = http.post("/api/jobs", json={"url": repo})
        if response.status_code != 202:
            sys.exit(f"{response.status_code} {response.text}")
        mark("accepted")
        job = response.json()["job"]["id"]
        with http.stream("GET", f"/api/jobs/{job}/events") as stream:
            for event in read_events(stream.iter_lines()):
                mark("first event")
                if event.type == "retry":
                    mark(f"attempt {event.data['attempt']}")
                if event.type == "progress" and event.data["stage"] == "history":
                    mark("cloned")
                if event.type == "chunk":
                    mark(f"first {event.data['kind']}")
                    downloads.get(event.data["url"]).raise_for_status()
                    chunks += 1
                if event.type in ("done", "failed"):
                    mark(event.type)
                    end = event.data
        if "city" in end:
            city = end["city"]
            data = downloads.get(city["url"]).raise_for_status().content
            mark("city downloaded")
            if data[:4] != b"CCTY" or len(data) != city["bytes"]:
                sys.exit("the city is damaged")
            facts = ", ".join(f"{city[key]} {key}" for key in ("files", "commits", "bytes"))
            print(f"{repo}: {facts}, {chunks} chunks")
        else:
            print(f"{repo}: {end}")
    for name, seconds in marks.items():
        print(f"  {name:16}{seconds:8.3f} s")


if __name__ == "__main__":
    main(*sys.argv[1:])
