"""Compare two versions of an infrastructure graph."""

from __future__ import annotations

import copy
import json
from dataclasses import dataclass, field

from infragraph.model import Edge, Graph, Node

ADDED, REMOVED, MODIFIED = "added", "removed", "modified"
SENSITIVE = ("password", "secret", "token", "key", "credential", "private", "cert")
MAX_VALUE = 60


@dataclass
class Change:
    path: str
    before: str | None
    after: str | None


@dataclass
class NodeChange:
    id: str
    label: str
    status: str
    source: str
    changes: list[Change] = field(default_factory=list)


@dataclass
class EdgeChange:
    source: str
    target: str
    kind: str
    status: str


@dataclass
class Diff:
    graph: Graph
    nodes: list[NodeChange]
    edges: list[EdgeChange]

    def count(self, status: str) -> int:
        return sum(1 for n in self.nodes if n.status == status)

    @property
    def empty(self) -> bool:
        return not self.nodes and not self.edges


def _flatten(value, prefix: str, out: dict[str, str]) -> None:
    if isinstance(value, dict):
        if not value and prefix:
            out[prefix] = "{}"
        for key, item in value.items():
            if key == "__is_block__":
                continue
            _flatten(item, f"{prefix}.{key}" if prefix else str(key), out)
    elif isinstance(value, list):
        if not value and prefix:
            out[prefix] = "[]"
        for i, item in enumerate(value):
            _flatten(item, f"{prefix}[{i}]", out)
    else:
        text = value if isinstance(value, str) else json.dumps(value, default=str)
        if len(text) >= 2 and text[0] == text[-1] == '"':
            text = text[1:-1]
        out[prefix] = text


def _shown(node: Node, path: str, value: str | None) -> str | None:
    if value is None:
        return None
    lower = path.lower()
    if node.type == "Secret" or any(word in lower for word in SENSITIVE):
        return "[hidden]"
    value = " ".join(value.split())
    return value if len(value) <= MAX_VALUE else value[: MAX_VALUE - 1] + "…"


def field_changes(before: Node, after: Node) -> list[Change]:
    old: dict[str, str] = {}
    new: dict[str, str] = {}
    _flatten(before.body, "", old)
    _flatten(after.body, "", new)
    changes = []
    for path in sorted(old.keys() | new.keys()):
        if old.get(path) != new.get(path):
            changes.append(Change(path, _shown(after, path, old.get(path)), _shown(after, path, new.get(path))))
    return changes


def _copy(node: Node, status: str | None) -> Node:
    clone = copy.copy(node)
    clone.tags = dict(node.tags)
    clone.status = status
    return clone


def diff_graphs(base: Graph, head: Graph) -> Diff:
    old = {n.id: n for n in base.nodes}
    new = {n.id: n for n in head.nodes}
    graph = Graph(title=head.title or base.title, warnings=list(head.warnings))
    nodes: list[NodeChange] = []

    for node in head.nodes:
        prior = old.get(node.id)
        if prior is None:
            graph.add_node(_copy(node, ADDED))
            nodes.append(NodeChange(node.id, node.label(), ADDED, node.source))
            continue
        changes = field_changes(prior, node)
        if prior.type != node.type:
            changes.insert(0, Change("type", prior.type, node.type))
        status = MODIFIED if changes else None
        graph.add_node(_copy(node, status))
        if changes:
            nodes.append(NodeChange(node.id, node.label(), MODIFIED, node.source, changes))
    for node in base.nodes:
        if node.id not in new:
            graph.add_node(_copy(node, REMOVED))
            nodes.append(NodeChange(node.id, node.label(), REMOVED, node.source))

    old_edges = {(e.source, e.target, e.kind) for e in base.edges}
    new_edges = {(e.source, e.target, e.kind) for e in head.edges}
    edges: list[EdgeChange] = []
    for key in sorted(old_edges | new_edges):
        status = ADDED if key not in old_edges else REMOVED if key not in new_edges else None
        graph.edges.append(Edge(*key, status))
        if status:
            edges.append(EdgeChange(*key, status))
    return Diff(graph, nodes, edges)


def focus(diff: Diff) -> Graph:
    """Keep changed resources and their direct neighbors."""
    keep = {n.id for n in diff.nodes}
    for e in diff.edges:
        keep.update((e.source, e.target))
    near = set(keep)
    for e in diff.graph.edges:
        if e.source in keep or e.target in keep:
            near.update((e.source, e.target))
    graph = Graph(title=diff.graph.title, warnings=list(diff.graph.warnings))
    graph.nodes = [n for n in diff.graph.nodes if n.id in near]
    graph.edges = [e for e in diff.graph.edges if e.source in near and e.target in near]
    return graph
