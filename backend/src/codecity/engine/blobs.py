"""Reads and parses every distinct blob once, in worker processes.

Each worker owns one `git cat-file --batch` process and sends back only facts, so blob contents never
pile up and never cross a process boundary.
"""

from __future__ import annotations

import multiprocessing
from collections.abc import Iterable, Iterator, Mapping
from concurrent.futures import ProcessPoolExecutor, as_completed
from concurrent.futures.process import BrokenProcessPool

from codecity.engine.git import BlobReader, GitRepo
from codecity.engine.model import AnalysisError
from codecity.engine.parse import BlobFacts, ImportRef, Kind, parse

BlobKey = tuple[str, Kind]

_BATCH_BLOBS = 64
_BATCH_BYTES = 1 << 20
_INLINE_BYTES = 2 << 20  # below this, starting processes costs more than it saves


class ParseCache:
    """Facts by blob and kind. Safe to share between analyses, because a blob never changes."""

    def __init__(self) -> None:
        self._facts: dict[BlobKey, BlobFacts] = {}
        self._imports: dict[tuple[ImportRef, ...], tuple[ImportRef, ...]] = {}

    def __contains__(self, key: BlobKey) -> bool:
        return key in self._facts

    def __getitem__(self, key: BlobKey) -> BlobFacts:
        return self._facts[key]

    def __len__(self) -> int:
        return len(self._facts)

    def add(self, key: BlobKey, facts: BlobFacts) -> None:
        # Most versions of a file have the same imports, so they share one tuple.
        shared = self._imports.setdefault(facts.imports, facts.imports)
        self._facts[key] = facts._replace(imports=shared)


def parse_blobs(
    repo: GitRepo,
    keys: Iterable[BlobKey],
    sizes: Mapping[str, int],
    cache: ParseCache,
    *,
    max_blob_bytes: int,
    workers: int,
) -> Iterator[list[BlobKey]]:
    """Fill `cache` with every key, yielding keys as they become available.

    Batches keep the order of `keys`; neighbours in history then share git's delta cache.
    """
    known: list[BlobKey] = []
    missing: list[BlobKey] = []
    for key in dict.fromkeys(keys):
        (known if key in cache else missing).append(key)
    if known:
        yield known
    batches = list(_batches(missing, sizes))
    if workers <= 1 or sum(sizes[sha] for sha, _ in missing) < _INLINE_BYTES:
        with repo.blobs(max_bytes=max_blob_bytes) as reader:
            for batch in batches:
                _store(cache, batch, _parse_batch(reader, batch))
                yield batch
        return
    # "spawn", because forking a process that has threads can deadlock.
    pool = ProcessPoolExecutor(
        min(workers, len(batches)),
        multiprocessing.get_context("spawn"),
        initializer=_start_worker,
        initargs=(repo, max_blob_bytes),
    )
    try:
        futures = {pool.submit(_work, batch): batch for batch in batches}
        for future in as_completed(futures):
            batch = futures.pop(future)
            _store(cache, batch, future.result())
            yield batch
    except BrokenProcessPool:
        raise AnalysisError("internal", "A parser process died.") from None
    finally:
        pool.shutdown(cancel_futures=True)


def _batches(keys: list[BlobKey], sizes: Mapping[str, int]) -> Iterator[list[BlobKey]]:
    batch: list[BlobKey] = []
    weight = 0
    for key in keys:
        batch.append(key)
        weight += sizes[key[0]]
        if len(batch) == _BATCH_BLOBS or weight >= _BATCH_BYTES:
            yield batch
            batch, weight = [], 0
    if batch:
        yield batch


def _store(cache: ParseCache, batch: list[BlobKey], results: list[BlobFacts]) -> None:
    for key, facts in zip(batch, results, strict=True):
        cache.add(key, facts)


def _parse_batch(reader: BlobReader, batch: list[BlobKey]) -> list[BlobFacts]:
    return [
        BlobFacts(blob.lines) if blob.data is None else parse(blob.data, blob.lines, kind)
        for blob, (_, kind) in zip(reader.read(sha for sha, _ in batch), batch, strict=True)
    ]


_reader: BlobReader | None = None


def _start_worker(repo: GitRepo, max_blob_bytes: int) -> None:
    global _reader
    _reader = repo.blobs(max_bytes=max_blob_bytes)


def _work(batch: list[BlobKey]) -> list[BlobFacts]:
    assert _reader is not None
    return _parse_batch(_reader, batch)
