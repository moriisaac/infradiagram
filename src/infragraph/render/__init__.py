from infragraph.render.dot import to_dot
from infragraph.render.json_out import to_json
from infragraph.render.layout import DIRECTIONS
from infragraph.render.mermaid import to_mermaid
from infragraph.render.svg import to_svg

__all__ = ["FORMATS", "to_dot", "to_json", "to_mermaid", "to_svg"]

FORMATS = ("mermaid", "dot", "json", "svg")


def render(graph, fmt: str, direction: str = "LR") -> str:
    if direction not in DIRECTIONS:
        raise ValueError("direction must be LR, RL, TB, or BT")
    if fmt == "mermaid":
        return to_mermaid(graph, direction)
    if fmt == "dot":
        return to_dot(graph, direction)
    if fmt == "json":
        return to_json(graph)
    if fmt == "svg":
        return to_svg(graph, direction)
    raise ValueError("format must be mermaid, dot, json, or svg")
