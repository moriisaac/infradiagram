from __future__ import annotations

import re
from pathlib import PurePosixPath

import hcl2

from infragraph.model import Graph, Node

REF = re.compile(
    r"\b(?:data\.([A-Za-z0-9_]+)\.([A-Za-z0-9_-]+)"
    r"|module\.([A-Za-z0-9_-]+)"
    r"|([A-Za-z][A-Za-z0-9_]*)\.([A-Za-z0-9_-]+))"
)


def unquote(value):
    if isinstance(value, str) and len(value) >= 2 and value[0] == '"' and value[-1] == '"':
        return value[1:-1]
    return value


def _provider(resource_type: str) -> str:
    if "_" in resource_type:
        return resource_type.split("_", 1)[0]
    return "terraform"


def _tags(body: dict) -> dict[str, str]:
    raw = body.get("tags")
    tags: dict[str, str] = {}
    if isinstance(raw, dict):
        items = raw.items()
    elif isinstance(raw, list) and raw and isinstance(raw[0], dict):
        items = raw[0].items()
    else:
        return tags
    for key, value in items:
        if key == "__is_block__":
            continue
        value = unquote(value)
        if isinstance(value, str) and not value.startswith("${"):
            tags[str(unquote(key))] = value
    return tags


def _walk_strings(value):
    if isinstance(value, str):
        yield unquote(value)
    elif isinstance(value, dict):
        for key, item in value.items():
            if key == "__is_block__":
                continue
            yield from _walk_strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _walk_strings(item)


def _refs_in(text: str) -> list[str]:
    found = []
    for match in REF.finditer(text):
        data_type, data_name, module_name, res_type, res_name = match.groups()
        if data_type and data_name:
            found.append(f"data.{data_type}.{data_name}")
        elif module_name:
            found.append(f"module.{module_name}")
        elif res_type and res_name and res_type not in {"var", "local", "each", "count", "path", "terraform", "self"}:
            found.append(f"{res_type}.{res_name}")
    return found


def parse_terraform(files: dict[str, str], graph: Graph) -> None:
    bodies: dict[str, dict] = {}

    for path, text in sorted(files.items()):
        if not path.endswith(".tf"):
            continue
        try:
            data = hcl2.loads(text)
        except Exception as exc:
            graph.warn(f"could not parse {path}: {exc}")
            continue

        for block in data.get("resource") or []:
            for raw_type, named in block.items():
                rtype = unquote(raw_type)
                if not isinstance(named, dict):
                    continue
                for raw_name, body in named.items():
                    name = unquote(raw_name)
                    node_id = f"{rtype}.{name}"
                    graph.add_node(
                        Node(
                            id=node_id,
                            type=rtype,
                            name=name,
                            provider=_provider(rtype),
                            source=path,
                            tags=_tags(body if isinstance(body, dict) else {}),
                        )
                    )
                    if isinstance(body, dict):
                        bodies[node_id] = body

        for block in data.get("data") or []:
            for raw_type, named in block.items():
                rtype = unquote(raw_type)
                if not isinstance(named, dict):
                    continue
                for raw_name, body in named.items():
                    name = unquote(raw_name)
                    node_id = f"data.{rtype}.{name}"
                    graph.add_node(
                        Node(
                            id=node_id,
                            type=f"data.{rtype}",
                            name=name,
                            provider=_provider(rtype),
                            source=path,
                            tags=_tags(body if isinstance(body, dict) else {}),
                        )
                    )
                    if isinstance(body, dict):
                        bodies[node_id] = body

        for block in data.get("module") or []:
            for raw_name, body in block.items():
                name = unquote(raw_name)
                node_id = f"module.{name}"
                graph.add_node(
                    Node(
                        id=node_id,
                        type="module",
                        name=name,
                        provider="terraform",
                        source=path,
                    )
                )
                if isinstance(body, dict):
                    bodies[node_id] = body

    known = graph.node_ids()
    for node_id, body in bodies.items():
        for text in _walk_strings(body):
            for target in _refs_in(text):
                if target in known:
                    kind = "depends_on" if text.strip("${}") == target or text == target else "reference"
                    # depends_on entries are stored as "${aws_vpc.main}"
                    if text.startswith("${") and text.endswith("}") and text[2:-1] == target:
                        kind = "depends_on" if _is_depends_on(body, text) else "reference"
                    graph.add_edge(node_id, target, kind)


def _is_depends_on(body: dict, text: str) -> bool:
    depends = body.get("depends_on")
    if isinstance(depends, list) and text in depends:
        return True
    return False
