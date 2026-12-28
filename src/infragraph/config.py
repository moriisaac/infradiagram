"""Repository settings from .infradiagram.yml."""

from __future__ import annotations

import fnmatch
import re
from dataclasses import dataclass, field
from pathlib import Path

import yaml

from infragraph.checks import RULES, SEVERITIES
from infragraph.model import Edge, Graph
from infragraph.render.layout import DIRECTIONS

CONFIG_NAMES = (".infradiagram.yml", ".infradiagram.yaml")
GROUPINGS = ("folder", "type", "provider", "scope")
BUILTIN_PATTERNS = {
    "ip": r"\b(?:\d{1,3}\.){3}\d{1,3}(?:/\d{1,2})?\b",
    "account_id": r"(?<!\d)\d{12}(?!\d)",
    "arn": r"arn:aws[\w-]*:[^\s\"']+",
    "email": r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+",
}
MASK = "[redacted]"
KEYS = {"title", "ignore", "hide", "group_by", "direction", "redact", "view", "checks"}
VIEWS = ("resources", "services")
REDACT_KEYS = {"tags", "patterns"}


@dataclass
class Config:
    title: str | None = None
    ignore: list[str] = field(default_factory=list)
    hide: list[str] = field(default_factory=list)
    group_by: str | None = None
    direction: str = "LR"
    view: str = "resources"
    disable_checks: list[str] = field(default_factory=list)
    fail_on: str = "error"
    redact_tags: list[str] = field(default_factory=list)
    redact_patterns: list[re.Pattern] = field(default_factory=list)
    path: Path | None = None

    def ignores(self, path: str) -> bool:
        parts = path.split("/")
        prefixes = ["/".join(parts[: i + 1]) for i in range(len(parts))]
        for pattern in self.ignore:
            clean = pattern.strip("/")
            if not clean:
                continue
            if "/" not in clean:
                if any(fnmatch.fnmatchcase(part, clean) for part in parts):
                    return True
            elif any(fnmatch.fnmatchcase(prefix, clean) for prefix in prefixes):
                return True
        return False


def _strings(data: dict, key: str) -> list[str]:
    value = data.get(key) or []
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise ValueError(f"{key} must be a list of strings")
    return list(value)


def _string(data: dict, key: str) -> str | None:
    value = data.get(key)
    if value is not None and not isinstance(value, str):
        raise ValueError(f"{key} must be a string")
    return value


def _pattern(value: str) -> re.Pattern:
    if len(value) > 200:
        raise ValueError("redact patterns must be 200 characters or fewer")
    try:
        return re.compile(BUILTIN_PATTERNS.get(value, value))
    except re.error as exc:
        raise ValueError(f"invalid redact pattern {value!r}: {exc}") from exc


def load_config(text: str) -> Config:
    try:
        data = yaml.safe_load(text) or {}
    except yaml.YAMLError as exc:
        raise ValueError(f"invalid YAML: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("config must be a YAML mapping")
    unknown = sorted(set(map(str, data)) - KEYS)
    if unknown:
        raise ValueError(f"unknown config key: {', '.join(unknown)}")

    group_by = _string(data, "group_by")
    if group_by and group_by not in GROUPINGS and not (group_by.startswith("tag:") and len(group_by) > 4):
        raise ValueError("group_by must be folder, type, provider, scope, or tag:KEY")
    direction = (_string(data, "direction") or "LR").upper()
    if direction not in DIRECTIONS:
        raise ValueError("direction must be LR, RL, TB, or BT")

    view = _string(data, "view") or "resources"
    if view not in VIEWS:
        raise ValueError("view must be resources or services")

    redact = data.get("redact") or {}
    if not isinstance(redact, dict):
        raise ValueError("redact must be a mapping with tags and patterns")
    unknown = sorted(set(map(str, redact)) - REDACT_KEYS)
    if unknown:
        raise ValueError(f"unknown redact key: {', '.join(unknown)}")

    checks = data.get("checks") or {}
    if not isinstance(checks, dict) or set(map(str, checks)) - {"disable", "fail_on"}:
        raise ValueError("checks must be a mapping with disable and fail_on")
    disabled = _strings(checks, "disable")
    unknown = sorted(set(disabled) - set(RULES))
    if unknown:
        raise ValueError(f"unknown check: {', '.join(unknown)}")
    fail_on = _string(checks, "fail_on") or "error"
    if fail_on not in (*SEVERITIES, "never"):
        raise ValueError("fail_on must be info, warning, error, or never")

    return Config(
        disable_checks=disabled,
        fail_on=fail_on,
        title=_string(data, "title"),
        ignore=_strings(data, "ignore"),
        hide=_strings(data, "hide"),
        group_by=group_by or None,
        direction=direction,
        view=view,
        redact_tags=_strings(redact, "tags"),
        redact_patterns=[_pattern(p) for p in _strings(redact, "patterns")],
    )


def read_config(path: Path) -> Config:
    try:
        config = load_config(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError(f"{path}: {exc}") from exc
    config.path = path.resolve()
    return config


def find_config(start: Path) -> Path | None:
    """Look in the target folder and its parents, stopping at the repository root."""
    folder = start.resolve()
    if folder.is_file():
        folder = folder.parent
    for candidate in (folder, *folder.parents):
        for name in CONFIG_NAMES:
            if (candidate / name).is_file():
                return candidate / name
        if (candidate / ".git").exists():
            break
    return None


def redact_graph(graph: Graph, config: Config) -> Graph:
    if not config.redact_tags and not config.redact_patterns:
        return graph

    def mask(text: str) -> str:
        for pattern in config.redact_patterns:
            text = pattern.sub(MASK, text)
        return text

    ids: dict[str, str] = {}
    taken: set[str] = set()
    for node in graph.nodes:
        masked = mask(node.id)
        candidate, n = masked, 2
        while candidate in taken:
            candidate, n = f"{masked}#{n}", n + 1
        taken.add(candidate)
        ids[node.id] = candidate
        node.id = candidate
        node.name = mask(node.name)
        node.source = mask(node.source)
        secret = {key for key in node.tags if any(fnmatch.fnmatchcase(key, rule) for rule in config.redact_tags)}
        if node.group:
            leaked = any(node.tags[key] == node.group for key in secret)
            node.group = MASK if leaked else mask(node.group)
        node.tags = {key: MASK if key in secret else mask(value) for key, value in node.tags.items()}
    graph.edges = [Edge(ids[e.source], ids[e.target], e.kind, e.status) for e in graph.edges if e.source in ids and e.target in ids]
    graph.warnings = [mask(w) for w in graph.warnings]
    if graph.title:
        graph.title = mask(graph.title)
    return graph
