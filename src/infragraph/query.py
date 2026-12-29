"""Find what a resource depends on and what depends on it."""

from __future__ import annotations

from collections import deque

from infragraph.model import Graph, Node

SCOPES = ("dependencies", "dependents", "both")


def find_node(graph: Graph, query: str) -> Node:
    for test in (lambda n: n.id == query, lambda n: n.label() == query, lambda n: n.name == query):
        found = [n for n in graph.nodes if test(n)]
        if len(found) == 1:
            return found[0]
        if found:
            options = ", ".join(sorted(n.id for n in found)[:8])
            raise ValueError(f"{query!r} matches several resources: {options}")
    raise ValueError(f"no resource named {query!r}")


def _walk(start: str, links: dict[str, list[str]], depth: int | None) -> dict[str, int]:
    seen = {start: 0}
    queue = deque([start])
    while queue:
        current = queue.popleft()
        if depth is not None and seen[current] >= depth:
            continue
        for nxt in links.get(current, ()):
            if nxt not in seen:
                seen[nxt] = seen[current] + 1
                queue.append(nxt)
    del seen[start]
    return seen


def related(graph: Graph, node_id: str, scope: str = "both", depth: int | None = None) -> dict[str, int]:
    if scope not in SCOPES:
        raise ValueError("scope must be dependencies, dependents, or both")
    out: dict[str, list[str]] = {}
    inc: dict[str, list[str]] = {}
    for e in graph.edges:
        out.setdefault(e.source, []).append(e.target)
        inc.setdefault(e.target, []).append(e.source)
    found: dict[str, int] = {}
    if scope in ("dependencies", "both"):
        found.update(_walk(node_id, out, depth))
    if scope in ("dependents", "both"):
        for key, dist in _walk(node_id, inc, depth).items():
            found[key] = min(dist, found.get(key, dist))
    return found


def subgraph(graph: Graph, node_id: str, scope: str = "both", depth: int | None = None) -> Graph:
    keep = {node_id, *related(graph, node_id, scope, depth)}
    return Graph(
        nodes=[n for n in graph.nodes if n.id in keep],
        edges=[e for e in graph.edges if e.source in keep and e.target in keep],
        warnings=list(graph.warnings),
        title=graph.title,
    )
