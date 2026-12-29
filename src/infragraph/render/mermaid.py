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
        if edge.kind == "depends_on" or edge.status == "removed":
            lines.append(f"  {left} -.-> {right}")
        else:
            lines.append(f"  {left} --> {right}")
    styles = {
        "added": "fill:#f2f6f1,stroke:#4f7a52,stroke-width:2px,color:#0f172a",
        "modified": "fill:#faf6ee,stroke:#a07a3c,stroke-width:2px,color:#0f172a",
        "removed": "fill:#faf1f0,stroke:#a0504a,stroke-width:2px,color:#0f172a",
    }
    for status, style in styles.items():
        ids = [mermaid_id(n.id, used) for n in graph.nodes if n.status == status]
        if ids:
            lines.append(f"  classDef {status} {style}")
            lines.append(f"  class {','.join(ids)} {status}")
    for i, edge in enumerate(graph.edges):
        if edge.status in ("added", "removed"):
            color = "#4f7a52" if edge.status == "added" else "#a0504a"
            lines.append(f"  linkStyle {i} stroke:{color},stroke-width:2px")
    return "\n".join(lines) + "\n"
