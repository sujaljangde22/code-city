from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

import pytest

from codecity import __version__
from codecity.engine.format import read
from codecity.engine.model import AnalysisError
from codecity.preload import CITIES, OUTPUT, preload

EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.\w")
NOW = 1_700_000_000


def make_clone(path: Path) -> None:
    author = "Ada <ada@example.com> 1600000000 +0000"
    stream = "".join(
        f"commit refs/heads/main\nauthor {author}\ncommitter {author}\ndata 4\nStep\n"
        f"M 100644 inline src/part{i}.py\ndata 6\nx = {i}\n\n"
        for i in range(3)
    )
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(path)], check=True)
    subprocess.run(["git", "-C", str(path), "fast-import", "--quiet"], input=stream.encode(), check=True)


def test_preload_writes_cities_and_their_index(tmp_path: Path) -> None:
    clones, output = tmp_path / "clones", tmp_path / "cities"
    clones.mkdir()
    for stem in ("a__one", "b__two.js"):
        make_clone(clones / f"{stem}.git")

    def build() -> dict[str, bytes]:
        preload(clones, output, ["b/two.js", "a/one"], clock=lambda: NOW)
        return {path.name: path.read_bytes() for path in output.iterdir()}

    files = build()
    assert set(files) == {"index.json", "a__one.bin", "b__two.js.bin"}  # and no temporary file
    first, second = json.loads(files["index.json"])["cities"]
    assert (first["name"], second["name"]) == ("two.js", "one")  # the order asked for
    city = read(files["b__two.js.bin"])
    assert "PRED" in city
    assert first == {
        "owner": "b",
        "name": "two.js",
        "sha": city.meta["repo"]["head"],
        "engine": __version__,
        "url": "/cities/b__two.js.bin",
        "bytes": len(files["b__two.js.bin"]),
        "files": 3,
        "commits": 3,
        "firstCommit": 1_600_000_000,
        "lastCommit": 1_600_000_000,
        "analysedAt": NOW,
    }
    assert build() == files


def test_a_failed_city_leaves_the_index_alone(tmp_path: Path) -> None:
    (tmp_path / "clones").mkdir()
    make_clone(tmp_path / "clones" / "a__one.git")
    output = tmp_path / "cities"
    preload(tmp_path / "clones", output, ["a/one"])
    before = (output / "index.json").read_bytes()
    with pytest.raises(AnalysisError):
        preload(tmp_path / "clones", output, ["a/one", "a/missing"])
    assert (output / "index.json").read_bytes() == before


def test_the_shipped_cities_are_current_and_hold_no_address() -> None:
    index = json.loads((OUTPUT / "index.json").read_text(encoding="utf-8"))["cities"]
    assert [f"{city['owner']}/{city['name']}" for city in index] == list(CITIES)
    for entry in index:
        data = (OUTPUT / Path(entry["url"]).name).read_bytes()
        city = read(data)
        assert city.meta["engine"] == __version__, "run `python -m codecity.preload`"
        assert (len(data), city.meta["repo"]["head"]) == (entry["bytes"], entry["sha"])
        assert entry["engine"] == __version__
        assert "PRED" in city
        assert not any(EMAIL.search(text) for text in [*city.strings, json.dumps(city.meta)])
