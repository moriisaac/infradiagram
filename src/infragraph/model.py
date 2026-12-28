from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class Node:
    id: str
    type: str
    name: str
    provider: str
    source: str
    group: str | None = None
    tags: dict[str, str] = field(default_factory=dict)
    body: dict = field(default_factory=dict, repr=False, compare=False)
    status: str | None = None

    def label(self) -> str:
        if self.provider == "service":
            return self.name
        return f"{self.type}.{self.name}" if self.provider != "kubernetes" else f"{self.type}/{self.name}"


@dataclass
class Edge:
    source: str
    target: str
    kind: str
    status: str | None = None


@dataclass
class Graph:
    nodes: list[Node] = field(default_factory=list)
    edges: list[Edge] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    title: str | None = None
    _ids: set[str] = field(default_factory=set, repr=False, compare=False)
    _edge_keys: set[tuple[str, str, str]] = field(default_factory=set, repr=False, compare=False)
    _warned: set[str] = field(default_factory=set, repr=False, compare=False)

    def node_ids(self) -> set[str]:
        return {n.id for n in self.nodes}

    def _known(self) -> set[str]:
        if len(self._ids) != len(self.nodes):
            self._ids = self.node_ids()
        return self._ids

    def add_node(self, node: Node) -> None:
        ids = self._known()
        if node.id in ids:
            self.warnings.append(f"duplicate resource {node.id} in {node.source}; keeping the first")
            return
        ids.add(node.id)
        self.nodes.append(node)

    def add_edge(self, source: str, target: str, kind: str) -> None:
        if source == target:
            return
        ids = self._known()
        if source not in ids or target not in ids:
            return
        if len(self._edge_keys) != len(self.edges):
            self._edge_keys = {(e.source, e.target, e.kind) for e in self.edges}
        key = (source, target, kind)
        if key in self._edge_keys:
            return
        self._edge_keys.add(key)
        self.edges.append(Edge(source, target, kind))

    def warn(self, message: str) -> None:
        if message not in self._warned:
            self._warned.add(message)
            self.warnings.append(message)
