from __future__ import annotations

import re
from pathlib import PurePosixPath

SKIP_DIRS = {
    ".git",
    ".github",
    ".terraform",
    ".venv",
    "venv",
    "node_modules",
    "vendor",
    "__pycache__",
    "dist",
    "build",
    ".idea",
    ".vscode",
}
SKIP_NAMES = {".DS_Store", "Thumbs.db"}
LOCK_NAMES = {
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "poetry.lock",
    "cargo.lock",
    "composer.lock",
}
SKIP_SUFFIXES = {
    ".lock",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".ico",
    ".zip",
    ".gz",
    ".tgz",
    ".tar",
    ".bz2",
    ".7z",
    ".rar",
    ".woff",
    ".woff2",
    ".ttf",
    ".eot",
    ".pyc",
    ".so",
    ".dylib",
    ".dll",
    ".exe",
    ".bin",
    ".pdf",
    ".wasm",
    ".jar",
}
KEEP_SUFFIXES = {".tf", ".yaml", ".yml", ".json", ".template"}
KEEP_NAMES = {"kustomization.yaml", "kustomization.yml", "Kustomization"}


def normalize_path(path: str) -> str:
    parts = [part for part in PurePosixPath(str(path).replace("\\", "/")).parts if part not in ("", ".", "..")]
    return "/".join(parts)


def skip_reason(path: str) -> str | None:
    clean = normalize_path(path)
    if not clean:
        return "empty path"
    parts = clean.split("/")
    name = parts[-1]
    if any(part in SKIP_DIRS for part in parts[:-1]) or name in SKIP_DIRS:
        if ".git" in parts:
            return "git metadata"
        return "ignored directory"
    if name in SKIP_NAMES:
        return "ignored file"
    lower = name.lower()
    if lower in LOCK_NAMES or lower.endswith(".lock"):
        return "lockfile"
    suffix = PurePosixPath(lower).suffix
    if suffix in SKIP_SUFFIXES:
        return "binary or archive"
    if name in KEEP_NAMES or lower.endswith(".tf.json") or suffix in KEEP_SUFFIXES:
        return None
    return "not an infrastructure file"


API_VERSION = re.compile(r"""^["']?apiVersion["']?\s*:""", re.M)
KIND = re.compile(r"""^["']?kind["']?\s*:""", re.M)
CFN_RESOURCES = re.compile(r"""^["']?Resources["']?\s*:""", re.M)
JSON_RESOURCES = re.compile(r'"Resources"\s*:\s*\{')


def content_kind(path: str, content: str) -> str | None:
    """Return terraform, cloudformation, or kubernetes when the file looks like one."""
    name = PurePosixPath(normalize_path(path)).name
    lower = name.lower()
    if lower.endswith((".tf", ".tf.json")):
        return "terraform"
    if name in KEEP_NAMES:
        return "kubernetes"
    if content.lstrip().startswith("{"):
        return "cloudformation" if JSON_RESOURCES.search(content) else None
    if lower.endswith(".json"):
        return None
    if CFN_RESOURCES.search(content):
        return "cloudformation"
    if lower.endswith((".yaml", ".yml")) and API_VERSION.search(content) and KIND.search(content):
        if "templates" in PurePosixPath(normalize_path(path)).parts[:-1] and "{{" in content:
            return None  # Unrendered Helm template.
        return "kubernetes"
    return None


def looks_binary(content: str) -> bool:
    return "\x00" in content


def saw_git(paths: list[str]) -> bool:
    return any(".git" in normalize_path(path).split("/") for path in paths)
