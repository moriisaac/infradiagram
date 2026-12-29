from __future__ import annotations

import io
import subprocess
import tarfile
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

from infragraph.project import ProjectError


def _git(cwd: Path, *args: str) -> bytes:
    try:
        return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True).stdout
    except FileNotFoundError as exc:
        raise ProjectError("git is not installed") from exc
    except subprocess.CalledProcessError as exc:
        raise ProjectError(exc.stderr.decode(errors="replace").strip() or "git failed") from exc


@contextmanager
def checkout(path: Path, ref: str):
    """Yield a copy of `path` as it was at `ref`."""
    path = path.resolve()
    cwd = path if path.is_dir() else path.parent
    root = Path(_git(cwd, "rev-parse", "--show-toplevel").decode().strip()).resolve()
    commit = _git(root, "rev-parse", "--verify", "--end-of-options", f"{ref}^{{commit}}").decode().strip()
    rel = path.relative_to(root).as_posix()
    with TemporaryDirectory(prefix="infradiagram-") as tmp:
        target = Path(tmp) / rel
        exists = rel == "." or _git(root, "ls-tree", "--name-only", commit, "--", rel).strip()
        if exists:
            args = ["archive", "--format=tar", commit] + ([] if rel == "." else ["--", rel])
            with tarfile.open(fileobj=io.BytesIO(_git(root, *args))) as tar:
                members = [m for m in tar.getmembers() if m.isfile() or m.isdir()]
                if hasattr(tarfile, "data_filter"):
                    tar.extractall(tmp, members=members, filter="data")
                else:
                    tar.extractall(tmp, members=members)
        elif path.is_dir():
            target.mkdir(parents=True)
        yield target
