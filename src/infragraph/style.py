from __future__ import annotations

from dataclasses import dataclass, field

import yaml


@dataclass
class Style:
    title: str | None = None
    hide: list[str] = field(default_factory=list)
    group_by: str | None = None


def load_style(text: str) -> Style:
    data = yaml.safe_load(text) or {}
    if not isinstance(data, dict):
        raise ValueError("style file must be a YAML mapping")
    hide = data.get("hide") or []
    if isinstance(hide, str):
        hide = [hide]
    if not isinstance(hide, list):
        raise ValueError("style hide must be a list of resource types")
    group_by = data.get("group_by")
    if group_by is not None and not isinstance(group_by, str):
        raise ValueError("style group_by must be a string")
    title = data.get("title")
    if title is not None and not isinstance(title, str):
        raise ValueError("style title must be a string")
    return Style(title=title, hide=[str(x) for x in hide], group_by=group_by)
