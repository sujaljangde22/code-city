"""Builds small real repositories with one `git fast-import` call. Fixed dates and identities."""

from __future__ import annotations

import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from codecity.engine.git import GitRepo

FIRST_COMMIT = 1_600_000_000
DAY = 86_400

Tree = dict[str, tuple[str, bytes]]  # path -> (mode, content)
Files = dict[str, bytes | str | tuple[str, bytes] | None]


def git(directory: Path, *arguments: str, stdin: bytes | None = None) -> str:
    done = subprocess.run(
        ["git", "--git-dir", str(directory), *arguments],
        input=stdin,
        capture_output=True,
        check=True,
        env=GitRepo.environment(),
    )
    return done.stdout.decode("utf-8", "surrogateescape")


def lines(count: int, tag: str = "line") -> str:
    return "".join(f"{tag} {i}\n" for i in range(count))


@dataclass
class RepoBuilder:
    directory: Path
    trees: list[Tree] = field(default_factory=list)
    _stream: list[bytes] = field(default_factory=list)

    def commit(
        self,
        files: Files | None = None,
        *,
        parents: list[int] | None = None,
        message: str | bytes = "change",
        author: str = "Ada Example <ada@example.com>",
        moves: dict[str, str] | None = None,
    ) -> int:
        """Record a commit and return its number.

        The tree starts from the first parent (default: the previous commit; [] makes a root), then
        `moves` are applied at once, then `files` (None deletes, a tuple sets the mode).
        """
        number = len(self.trees)
        if parents is None:
            parents = [number - 1] if number else []
        tree = dict(self.trees[parents[0]]) if parents else {}
        moved = {new: tree.pop(old) for old, new in (moves or {}).items()}
        tree.update(moved)
        for path, content in (files or {}).items():
            if content is None:
                del tree[path]
            elif isinstance(content, tuple):
                tree[path] = content
            else:
                mode = tree[path][0] if path in tree else "100644"
                tree[path] = (mode, content.encode() if isinstance(content, str) else content)
        self.trees.append(tree)
        self._write(number, tree, parents, message, author)
        return number

    def build(self, head: int | None = None) -> GitRepo:
        """Write the repository as a bare clone would have it; `head` defaults to the last commit."""
        subprocess.run(
            ["git", "init", "-q", "--bare", "-b", "main", str(self.directory)],
            check=True,
            env=GitRepo.environment(),
        )
        marks = self.directory / "marks"
        stream = b"".join(self._stream)
        git(self.directory, "fast-import", "--quiet", f"--export-marks={marks}", stdin=stream)
        self.shas = [""] * len(self.trees)
        for line in marks.read_text().splitlines():
            mark, sha = line.split()
            self.shas[int(mark[1:]) - 1] = sha
        if self.shas:
            tip = self.shas[len(self.shas) - 1 if head is None else head]
            git(self.directory, "update-ref", "refs/heads/main", tip)
        return GitRepo(self.directory)

    def _write(self, number: int, tree: Tree, parents: list[int], message: str | bytes, author: str) -> None:
        when = f"{FIRST_COMMIT + number * DAY} +0000"
        text = message.encode() if isinstance(message, str) else message
        out = self._stream
        out.append(f"commit refs/import/{number}\nmark :{number + 1}\n".encode())
        out.append(f"author {author} {when}\ncommitter {author} {when}\n".encode())
        out.append(f"data {len(text)}\n".encode() + text + b"\n")
        for position, parent in enumerate(parents):
            out.append(f"{'merge' if position else 'from'} :{parent + 1}\n".encode())
        out.append(b"deleteall\n")
        for path, (mode, content) in tree.items():
            name = path.encode("utf-8", "surrogateescape")
            quoted = name.replace(b"\\", b"\\\\").replace(b'"', b'\\"').replace(b"\n", b"\\n")
            if mode == "160000":
                out.append(b"M 160000 " + content + b' "' + quoted + b'"\n')
            else:
                out.append(f"M {mode} inline ".encode() + b'"' + quoted + b'"\n')
                out.append(f"data {len(content)}\n".encode() + content + b"\n")
        out.append(b"\n")
