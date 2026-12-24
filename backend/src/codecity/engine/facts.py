"""Facts about the files that exist at one revision: the input of the prediction model."""

from __future__ import annotations

from collections import Counter

from codecity.engine.blobs import ParseCache, parse_blobs
from codecity.engine.classify import is_generated, is_test, language
from codecity.engine.coupling import coupled_pairs
from codecity.engine.git import GitRepo
from codecity.engine.imports import Span, resolve_imports
from codecity.engine.model import AnalyzeOptions, FileFacts, History
from codecity.engine.parse import kind_of
from codecity.engine.timeline import binary_files, build_timelines
from codecity.engine.workers import worker_count

_DEFAULTS = AnalyzeOptions()


def file_facts(
    repo: GitRepo,
    history: History,
    *,
    options: AnalyzeOptions = _DEFAULTS,
    cache: ParseCache | None = None,
) -> list[FileFacts]:
    """Facts for every text file alive at `history.head`, by file id.

    Binary, vendored and generated files are left out, as they are in a city. Share one `cache`
    between calls for revisions of the same repository, so that unchanged files are parsed once.
    """
    cache = ParseCache() if cache is None else cache
    binary = binary_files(history)
    head = build_timelines(history, [len(history.mainline) - 1])
    spans = [
        Span(file_id, path, blob, mask)
        for file_id, timeline in sorted(head.items())
        if file_id not in binary and not is_generated(history.files[file_id].path)
        for path, blob, mask in timeline.spans(1)
    ]
    sizes = repo.sizes({span.blob for span in spans})
    keys = [(span.blob, kind_of(span.path)) for span in spans]
    for _ in parse_blobs(
        repo,
        keys,
        sizes,
        cache,
        max_blob_bytes=options.max_blob_bytes,
        workers=worker_count(options.parse_workers),
    ):
        pass
    fan_out: Counter[int] = Counter()
    fan_in: Counter[int] = Counter()
    for source, target in resolve_imports(spans, cache):
        fan_out[source] += 1
        fan_in[target] += 1
    coupled: Counter[int] = Counter()
    for pair in coupled_pairs(
        history.commits,
        {span.file for span in spans},
        max_files=options.coupling_max_files,
        min_together=options.coupling_min_together,
        min_strength=options.coupling_min_strength,
    ):
        coupled[pair.a] += 1
        coupled[pair.b] += 1
    result = []
    for span, key in zip(spans, keys, strict=True):
        facts = cache[key]
        result.append(
            FileFacts(
                file_id=span.file,
                path=span.path,
                lang=language(span.path),
                is_test=is_test(span.path),
                bytes=sizes[span.blob],
                loc=facts.loc,
                complexity=facts.complexity,
                functions=facts.functions,
                fan_in=fan_in[span.file],
                fan_out=fan_out[span.file],
                coupled=coupled[span.file],
            )
        )
    return result
