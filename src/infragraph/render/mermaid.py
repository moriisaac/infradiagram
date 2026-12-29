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
        "added": "fill:#f0fdf4,stroke:#16a34a,stroke-width:2px,color:#0f172a",
        "modified": "fill:#fffbeb,stroke:#d97706,stroke-width:2px,color:#0f172a",
        "removed": "fill:#fef2f2,stroke:#dc2626,stroke-width:2px,color:#0f172a",
    }
    for status, style in styles.items():
        ids = [mermaid_id(n.id, used) for n in graph.nodes if n.status == status]
        if ids:
            lines.append(f"  classDef {status} {style}")
            lines.append(f"  class {','.join(ids)} {status}")
    for i, edge in enumerate(graph.edges):
        if edge.status in ("added", "removed"):
            color = "#16a34a" if edge.status == "added" else "#dc2626"
            lines.append(f"  linkStyle {i} stroke:{color},stroke-width:2px")
    return "\n".join(lines) + "\n"
