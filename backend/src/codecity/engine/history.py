"""Reads a repository's history into commits, file identities and authors.

Snapshots follow the first-parent chain (the main line). Statistics come from every non-merge commit,
each assigned to the mainline commit that brought it in. Only what is reachable from the requested
revision is read, so a history for an old revision cannot contain anything from its future.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

from codecity.engine.authors import AuthorTable
from codecity.engine.bugfix import changes_product, claims_fix
from codecity.engine.git import GitRepo, TreeChange
from codecity.engine.identity import FileTracker, compose_renames
from codecity.engine.model import NONE, AnalysisError, Commit, FileChange, History
from codecity.engine.workers import worker_count

_DIFF_BATCH = 500  # commits per git process: enough to hide its start-up, few enough to balance
_MAX_SUBJECT = 300


@dataclass(slots=True)
class _Node:
    sha: str
    parents: tuple[str, ...]
    time: int
    person: int
    subject: str
    claims_fix: bool
    mainline_index: int = -1

    @property
    def is_merge(self) -> bool:
        return len(self.parents) > 1


def read_history(
    repo: GitRepo,
    rev: str = "HEAD",
    *,
    max_commits: int = 150_000,
    workers: int = 0,
    on_progress: Callable[[float], None] | None = None,
) -> History:
    """History reachable from `rev`.

    A file appears at most once in a commit's changes. Changes to paths that never reached the main
    line, symlinks and submodules are left out. `on_progress` receives a fraction from 0 to 1.
    """
    head = repo.resolve(rev)
    total = repo.count_commits(head)
    if total > max_commits:
        raise AnalysisError(
            "too_many_commits", f"The repository has {total:,} commits; the limit is {max_commits:,}."
        )
    people = AuthorTable()
    nodes = _read_nodes(repo, head, people)
    mainline = _assign_to_mainline(nodes, head)
    authors, author_of = people.finish()

    groups: list[list[_Node]] = [[] for _ in mainline]
    for node in nodes.values():
        if not node.is_merge or node is mainline[node.mainline_index]:
            groups[node.mainline_index].append(node)
    ordered = [node for group in groups for node in group]
    diffs = _read_diffs(repo, ordered, worker_count(workers))

    def commit(node: _Node, diff: Sequence[TreeChange], changes: list[FileChange]) -> Commit:
        return Commit(
            node.sha,
            node.time,
            author_of[node.person],
            node.subject,
            node.claims_fix and changes_product(change.path for change in diff),
            node.mainline_index,
            node.is_merge,
            changes,
        )

    tracker = FileTracker()
    on_main: list[Commit] = []
    commits: list[Commit] = []
    done = 0
    for index, group in enumerate(groups):
        *branch, tip = group
        branch_diffs = [next(diffs) for _ in branch]
        tip_diff = next(diffs)
        on_main.append(commit(tip, tip_diff, tracker.advance(index, tip_diff, compose_renames(branch_diffs))))
        resolved = tracker.resolve_branch(branch_diffs)
        commits.extend(map(commit, branch, branch_diffs, resolved))
        if not tip.is_merge:
            commits.append(on_main[-1])
        done += len(group)
        if on_progress and (index % 100 == 0 or done == len(ordered)):
            on_progress(done / len(ordered))
    return History(head, repo.branch(), on_main, commits, tracker.files, authors)


def _read_nodes(repo: GitRepo, head: str, people: AuthorTable) -> dict[str, _Node]:
    """All commits by sha, parents before children."""
    nodes = []
    for record in repo.log(head):
        subject = record.message.strip().partition("\n")[0][:_MAX_SUBJECT]
        nodes.append(
            _Node(
                record.sha,
                record.parents,
                min(max(record.time, 0), NONE - 1),
                people.add(record.author_name, record.author_email),
                subject,
                claims_fix(record.message),
            )
        )
    return {node.sha: node for node in reversed(nodes)}


def _assign_to_mainline(nodes: dict[str, _Node], head: str) -> list[_Node]:
    """Give every commit the index of the first mainline commit that can reach it."""
    mainline = [nodes[head]]
    while mainline[-1].parents:
        mainline.append(nodes[mainline[-1].parents[0]])
    mainline.reverse()
    for index, node in enumerate(mainline):
        node.mainline_index = index
    for index, node in enumerate(mainline):
        pending = list(node.parents[1:])
        while pending:
            other = nodes[pending.pop()]
            if other.mainline_index < 0:
                other.mainline_index = index
                pending.extend(other.parents)
    return mainline


def _read_diffs(repo: GitRepo, nodes: Sequence[_Node], workers: int) -> Iterator[list[TreeChange]]:
    """First-parent diffs in the order of `nodes`, read by several git processes at once."""
    batches = [nodes[i : i + _DIFF_BATCH] for i in range(0, len(nodes), _DIFF_BATCH)]

    def read(batch: Sequence[_Node]) -> list[list[TreeChange]]:
        return repo.diffs([(node.sha, node.parents[0] if node.parents else None) for node in batch])

    with ThreadPoolExecutor(workers, thread_name_prefix="git-diff") as pool:
        for batch in pool.map(read, batches):
            yield from batch
