from infragraph.model import Graph
from infragraph.render.ids import IdMap, mermaid_id, mermaid_text


def to_mermaid(graph: Graph, direction: str = "LR") -> str:
    used = IdMap()
    lines = [f"flowchart {direction}"]
    if graph.title:
        lines.append(f"  %% {mermaid_text(graph.title)}")

    groups: dict[str | None, list] = {}
    for node in graph.nodes:
        groups.setdefault(node.group, []).append(node)

    grouped = [g for g in groups if g]
    if grouped:
        for group in sorted(grouped):
            gid = mermaid_id("group:" + group, used)
            lines.append(f'  subgraph {gid}["{mermaid_text(group)}"]')
            for node in groups[group]:
                nid = mermaid_id(node.id, used)
                lines.append(f'    {nid}["{mermaid_text(node.label())}"]')
            lines.append("  end")
        for node in groups.get(None, []):
            nid = mermaid_id(node.id, used)
            lines.append(f'  {nid}["{mermaid_text(node.label())}"]')
    else:
        for node in graph.nodes:
            nid = mermaid_id(node.id, used)
            lines.append(f'  {nid}["{mermaid_text(node.label())}"]')

    for edge in graph.edges:
        left = mermaid_id(edge.source, used)
        right = mermaid_id(edge.target, used)
        if edge.kind == "depends_on":
            lines.append(f"  {left} -.-> {right}")
        else:
            lines.append(f"  {left} --> {right}")
    return "\n".join(lines) + "\n"
