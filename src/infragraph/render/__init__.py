from infragraph.render.dot import to_dot
from infragraph.render.json_out import to_json
from infragraph.render.mermaid import to_mermaid

__all__ = ["to_dot", "to_json", "to_mermaid"]


def render(graph, fmt: str) -> str:
    if fmt == "mermaid":
        return to_mermaid(graph)
    if fmt == "dot":
        return to_dot(graph)
    if fmt == "json":
        return to_json(graph)
    raise ValueError("format must be mermaid, dot, or json")
