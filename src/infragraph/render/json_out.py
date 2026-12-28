import json

from infragraph.model import Graph


def to_dict(graph: Graph) -> dict:
    return {
        "title": graph.title,
        "nodes": [
            {
                "id": n.id,
                "type": n.type,
                "name": n.name,
                "provider": n.provider,
                "source": n.source,
                "group": n.group,
                "tags": n.tags,
                "label": n.label(),
            }
            for n in graph.nodes
        ],
        "edges": [{"from": e.source, "to": e.target, "kind": e.kind} for e in graph.edges],
        "warnings": graph.warnings,
    }


def to_json(graph: Graph) -> str:
    return json.dumps(to_dict(graph), indent=2) + "\n"
