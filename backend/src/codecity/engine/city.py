"""The analysed repository as rows and columns, and its encoding as CCTY containers."""

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from itertools import accumulate, pairwise
from typing import Any

from codecity.engine.blobs import ParseCache
from codecity.engine.classify import is_test, language
from codecity.engine.coupling import Pair
from codecity.engine.districts import District, Folder, folder_tree
from codecity.engine.format import StringTable, Writer
from codecity.engine.imports import mask_ranges
from codecity.engine.model import NONE, FileFlag, History, Prediction
from codecity.engine.parse import kind_of
from codecity.engine.timeline import Timeline, snapshot_of

_TOP_AUTHORS = 8
_U16_MAX = 0xFFFF


@dataclass(slots=True)
class CityFile:
    """One building. Its position in `City.files` is the file index of the format."""

    path: str
    timeline: Timeline
    max_bytes: int


@dataclass(slots=True)
class City:
    history: History
    snapshots: list[int]
    districts: list[District]
    files: list[CityFile]  # in the order of the districts and their paths
    district_ranges: list[range] = field(init=False)  # the rows of each district

    def __post_init__(self) -> None:
        ends = list(accumulate(len(district.paths) for district in self.districts))
        self.district_ranges = [range(*rows) for rows in pairwise([0, *ends])]


def encode_skeleton(city: City, meta: Mapping[str, Any]) -> bytes:
    writer = Writer(partial=True)
    writer.meta(meta)
    _write_layout(writer, city, StringTable(), [_layout_flags(file) for file in city.files])
    return writer.finish()


def encode_district(city: City, district: int, cache: ParseCache) -> bytes:
    rows = city.district_ranges[district]
    writer = Writer(partial=True)
    writer.meta({"district": district, "firstFile": rows.start})
    _write_time(writer, [city.files[row] for row in rows], cache)
    return writer.finish()


def write_city(
    city: City,
    cache: ParseCache,
    imports: Mapping[tuple[int, int], int],
    pairs: Sequence[Pair],
    prediction: Prediction | None,
) -> Writer:
    """Every section except META, which the caller adds last because it holds the time this took.

    `imports` and `pairs` use file ids, like everything outside this module.
    """
    row_of = {file.timeline.file_id: row for row, file in enumerate(city.files)}
    flags = [_layout_flags(file) | _parse_flags(file, cache) for file in city.files]
    writer = Writer()
    strings = StringTable()
    paths = _path_rows(city, strings)
    authors = _author_rows(city, row_of, strings)
    _write_layout(writer, city, strings, flags)
    _write_time(writer, city.files, cache)
    _write_heat(writer, city, row_of)
    writer.csr("AUTH", *authors)
    _write_imports(writer, imports, row_of)
    _write_coupling(writer, pairs, imports, row_of, flags)
    writer.csr("PATH", *paths)
    if prediction is not None:
        scores = [prediction.scores.get(file.timeline.file_id, float("nan")) for file in city.files]
        writer.plain("PRED", len(scores), {"score": scores})
    return writer


def _write_layout(writer: Writer, city: City, strings: StringTable, flags: Sequence[int]) -> None:
    folders = folder_tree(file.path for file in city.files)
    folder_row = {folder: row for row, folder in enumerate(folders)}
    folder_names = [strings.add(folder[-1] if folder else "") for folder in folders]
    names, homes = [], []
    for file in city.files:
        *folder, name = file.path.split("/")
        names.append(strings.add(name))
        homes.append(folder_row[tuple(folder)])
    districts = [row for row, district in enumerate(city.districts) for _ in district.paths]
    shown = [city.history.mainline[index] for index in city.snapshots]

    writer.strings(strings)
    writer.plain(
        "SNAP",
        len(shown),
        {
            "time": [commit.time for commit in shown],
            "mainlineIndex": city.snapshots,
            "sha": list(b"".join(bytes.fromhex(commit.sha) for commit in shown)),
        },
    )
    writer.plain(
        "DIRS", len(folders), {"parent": [_parent(f, folder_row) for f in folders], "name": folder_names}
    )
    writer.plain(
        "DIST",
        len(city.districts),
        {
            "dir": [folder_row[district.folder] for district in city.districts],
            "firstFile": [rows.start for rows in city.district_ranges],
            "fileCount": [len(rows) for rows in city.district_ranges],
        },
    )
    writer.plain(
        "FILE",
        len(city.files),
        {
            "name": names,
            "dir": homes,
            "maxBytes": [min(file.max_bytes, NONE - 1) for file in city.files],
            "district": districts,
            "lang": [int(language(file.path)) for file in city.files],
            "flags": flags,
        },
    )


def _parent(folder: Folder, rows: Mapping[Folder, int]) -> int:
    return rows[folder[:-1]] if folder else NONE


def _layout_flags(file: CityFile) -> int:
    alive = FileFlag.ALIVE if file.timeline.alive else 0
    return alive | (FileFlag.TEST if is_test(file.path) else 0)


def _parse_flags(file: CityFile, cache: ParseCache) -> int:
    """Parsed only if every version shown was, or a missing import would prove nothing."""
    versions = [cache[blob, kind_of(path)] for _, path, blob in file.timeline.versions() if blob is not None]
    parsed = language(file.path).parsed and all(version.parsed for version in versions)
    errors = any(version.has_errors for version in versions)
    return (FileFlag.PARSED if parsed else 0) | (FileFlag.PARSE_ERRORS if errors else 0)


def _write_time(writer: Writer, files: Iterable[CityFile], cache: ParseCache) -> None:
    offsets, snaps, locs, complexities, functions = [0], [], [], [], []
    for file in files:
        previous: tuple[int, int, int] | None = None
        for at, path, blob in file.timeline.versions():
            facts = cache[blob, kind_of(path)] if blob is not None else None
            values = (min(facts.loc, NONE - 1), facts.complexity, facts.functions) if facts else (NONE, 0, 0)
            if values != previous:
                snaps.append(at)
                locs.append(values[0])
                complexities.append(values[1])
                functions.append(values[2])
                previous = values
        offsets.append(len(snaps))
    writer.csr(
        "TIME", offsets, {"snap": snaps, "loc": locs, "complexity": complexities, "functions": functions}
    )


def _write_heat(writer: Writer, city: City, row_of: Mapping[int, int]) -> None:
    heat: dict[tuple[int, int], list[int]] = defaultdict(lambda: [0, 0, 0])
    for commit in city.history.commits:
        at = snapshot_of(city.snapshots, commit.mainline_index)
        for change in commit.changes:
            row = row_of.get(change.file_id)
            if row is not None:
                cell = heat[row, at]
                cell[0] += change.added + change.deleted
                cell[1] += 1
                cell[2] += commit.is_fix
    offsets = _offsets(Counter(row for row, _ in heat), len(city.files))
    ordered = sorted(heat.items())
    writer.csr(
        "HEAT",
        offsets,
        {
            "snap": [at for (_, at), _ in ordered],
            "churn": [min(cell[0], NONE) for _, cell in ordered],
            "commits": [cell[1] for _, cell in ordered],
            "fixes": [cell[2] for _, cell in ordered],
        },
    )


def _author_rows(
    city: City, row_of: Mapping[int, int], strings: StringTable
) -> tuple[list[int], dict[str, list[int]]]:
    commits_by: dict[int, Counter[int]] = defaultdict(Counter)
    for commit in city.history.commits:
        for change in commit.changes:
            row = row_of.get(change.file_id)
            if row is not None:
                commits_by[row][commit.author] += 1
    offsets: list[int] = [0]
    authors: list[int] = []
    counts: list[int] = []
    distinct: list[int] = []
    for row in range(len(city.files)):
        people = commits_by[row]
        top = sorted(people.items(), key=lambda entry: (-entry[1], entry[0]))[:_TOP_AUTHORS]
        authors += [strings.add(city.history.authors[author]) for author, _ in top]
        counts += [count for _, count in top]
        distinct.append(len(people))
        offsets.append(len(authors))
    return offsets, {"author": authors, "commits": counts, "distinct": distinct}


def _path_rows(city: City, strings: StringTable) -> tuple[list[int], dict[str, list[int]]]:
    offsets: list[int] = [0]
    snaps: list[int] = []
    paths: list[int] = []
    for file in city.files:
        shown = file.timeline.paths
        if len(shown) > 1 or shown[0][1] != file.path:
            snaps += [at for at, _ in shown]
            paths += [strings.add(path) for _, path in shown]
        offsets.append(len(snaps))
    return offsets, {"snap": snaps, "path": paths}


def _write_imports(writer: Writer, imports: Mapping[tuple[int, int], int], row_of: Mapping[int, int]) -> None:
    rows = sorted(
        (row_of[source], row_of[target], first, last)
        for (source, target), mask in imports.items()
        for first, last in mask_ranges(mask)
    )
    columns = zip(*rows, strict=True) if rows else ((), (), (), ())
    writer.plain("IMPT", len(rows), dict(zip(("src", "dst", "from", "to"), columns, strict=True)))


def _write_coupling(
    writer: Writer,
    pairs: Sequence[Pair],
    imports: Mapping[tuple[int, int], int],
    row_of: Mapping[int, int],
    flags: Sequence[int],
) -> None:
    rows = []
    for a, b, together, strength in pairs:
        first, second = sorted((row_of[a], row_of[b]))
        if (a, b) in imports or (b, a) in imports:
            kind = 0
        else:
            kind = 1 if flags[first] & flags[second] & FileFlag.PARSED else 2
        rows.append((first, second, together, round(strength * _U16_MAX), kind))
    rows.sort()
    columns = zip(*rows, strict=True) if rows else ((), (), (), (), ())
    writer.plain(
        "COUP", len(rows), dict(zip(("a", "b", "together", "strength", "kind"), columns, strict=True))
    )


def _offsets(counts: Mapping[int, int], rows: int) -> list[int]:
    offsets = [0]
    for row in range(rows):
        offsets.append(offsets[-1] + counts.get(row, 0))
    return offsets
