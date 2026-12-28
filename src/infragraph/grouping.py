from __future__ import annotations

from pathlib import PurePosixPath

from infragraph.model import Graph


def apply_style(graph: Graph, hide: list[str], title: str | None) -> Graph:
    if title:
        graph.title = title
    if not hide:
        return graph
    hidden = set(hide)
    drop = {n.id for n in graph.nodes if n.type in hidden}
    graph.nodes = [n for n in graph.nodes if n.id not in drop]
    graph.edges = [e for e in graph.edges if e.source not in drop and e.target not in drop]
    return graph


def group_graph(graph: Graph, group_by: str | None) -> Graph:
    if not group_by:
        for node in graph.nodes:
            node.group = None
        return graph

    if group_by == "folder":
        for node in graph.nodes:
            parent = str(PurePosixPath(node.source).parent)
            node.group = "." if parent in ("", ".") else parent
        return graph

    if group_by.startswith("tag:"):
        key = group_by.split(":", 1)[1]
        if not key:
            raise ValueError("tag grouping needs a key, for example tag:Name")
        for node in graph.nodes:
            node.group = node.tags.get(key) or "untagged"
        return graph

    raise ValueError("group_by must be folder or tag:KEY")
