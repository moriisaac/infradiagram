from infragraph.model import Graph
from infragraph.render.ids import IdMap, mermaid_id


STATUS = {"added": "#16a34a", "modified": "#d97706", "removed": "#dc2626"}


def _dot(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


def to_dot(graph: Graph, direction: str = "LR") -> str:
    used = IdMap()
    lines = ["digraph infradiagram {", f"  rankdir={direction};"]
    if graph.title:
        lines.append(f'  label="{_dot(graph.title)}";')

    groups: dict[str | None, list] = {}
    for node in graph.nodes:
        groups.setdefault(node.group, []).append(node)

    grouped = [g for g in groups if g]
    cluster = 0
    if grouped:
        for group in sorted(grouped):
            lines.append(f"  subgraph cluster_{cluster} {{")
            lines.append(f'    label="{_dot(group)}";')
            for node in groups[group]:
                nid = mermaid_id(node.id, used)
                lines.append(f'    {nid} [label="{_dot(node.label())}"];')
            lines.append("  }")
            cluster += 1
        for node in groups.get(None, []):
            nid = mermaid_id(node.id, used)
            lines.append(f'  {nid} [label="{_dot(node.label())}"];')
    else:
        for node in graph.nodes:
            nid = mermaid_id(node.id, used)
            lines.append(f'  {nid} [label="{_dot(node.label())}"];')

    for edge in graph.edges:
        left = mermaid_id(edge.source, used)
        right = mermaid_id(edge.target, used)
        style = ' [style=dashed]' if edge.kind == "depends_on" else ""
        lines.append(f"  {left} -> {right}{style};")
    lines.append("}")
    return "\n".join(lines) + "\n"
