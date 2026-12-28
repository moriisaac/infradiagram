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

    def label(self) -> str:
        return f"{self.type}.{self.name}" if self.provider != "kubernetes" else f"{self.type}/{self.name}"


@dataclass
class Edge:
    source: str
    target: str
    kind: str


@dataclass
class Graph:
    nodes: list[Node] = field(default_factory=list)
    edges: list[Edge] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    title: str | None = None

    def node_ids(self) -> set[str]:
        return {n.id for n in self.nodes}

    def add_node(self, node: Node) -> None:
        if node.id in self.node_ids():
            self.warnings.append(f"duplicate resource {node.id} in {node.source}; keeping the first")
            return
        self.nodes.append(node)

    def add_edge(self, source: str, target: str, kind: str) -> None:
        if source == target:
            return
        ids = self.node_ids()
        if source not in ids or target not in ids:
            return
        for edge in self.edges:
            if edge.source == source and edge.target == target and edge.kind == kind:
                return
        self.edges.append(Edge(source, target, kind))

    def warn(self, message: str) -> None:
        if message not in self.warnings:
            self.warnings.append(message)
