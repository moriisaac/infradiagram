from __future__ import annotations

from xml.sax.saxutils import escape

from infragraph.grouping import category_for
from infragraph.model import Graph, Node
from infragraph.render.layout import Box, layout
from infragraph.services import owner_of

MARGIN = 32
CATEGORY_COLORS = {
    "Network": "#4a6f8a", "Compute": "#6b5b7b", "Config": "#6f7f5a", "Scaling": "#a07a3c",
    "Security": "#9a5a52", "Database": "#4f7f7a", "Storage": "#7d6e5d", "Messaging": "#8a6a78",
    "Other": "#a3a8ad",
}
EDGE_STYLES = {
    "traffic": ("#4a6f8a", ""),
    "scaling": ("#a07a3c", "6 4"),
    "identity": ("#7a8088", "1 4"),
    "reference": ("#a3a8ad", "4 4"),
    "depends_on": ("#a3a8ad", "8 4 2 4"),
}
TECH_COLORS = {"SVC": ("#e8edf2", "#1e3a5f"), "TF": ("#f1ebf8", "#7b42bc"), "CFN": ("#fcf1e8", "#c2621a"), "K8S": ("#eaf0fc", "#326ce5")}
STATUS_STYLES = {
    "added": ("#4f7a52", "#f2f6f1", "+"),
    "modified": ("#a07a3c", "#faf6ee", "~"),
    "removed": ("#a0504a", "#faf1f0", "−"),
}
SANS = "Inter, -apple-system, Segoe UI, Helvetica, Arial, sans-serif"
MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"


def _n(value: float) -> str:
    return f"{value:.1f}".rstrip("0").rstrip(".")


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _tech(node: Node) -> str:
    if node.provider == "service":
        return "SVC"
    if node.provider == "kubernetes":
        return "K8S"
    return "CFN" if "::" in node.type else "TF"


def _kind(kind: str) -> str:
    if kind == "selector":
        return "traffic"
    return kind if kind in EDGE_STYLES else "reference"


def _edge_path(a: Box, b: Box, vertical: bool = False) -> str:
    gap = 4
    stacked = vertical and (b.y >= a.y + a.h or b.y + b.h <= a.y)
    if not stacked and (b.x >= a.x + a.w or b.x + b.w <= a.x):
        right = b.x >= a.x + a.w
        x1 = a.x + a.w + 2 if right else a.x - 2
        x2 = b.x - gap if right else b.x + b.w + gap
        y1, y2 = a.y + a.h / 2, b.y + b.h / 2
        mid = (x1 + x2) / 2
        points = (x1, y1, mid, y1, mid, y2, x2, y2)
    else:
        down = b.y > a.y
        y1 = a.y + a.h + 2 if down else a.y - 2
        y2 = b.y - gap if down else b.y + b.h + gap
        x1, x2 = a.x + a.w / 2, b.x + b.w / 2
        mid = (y1 + y2) / 2
        points = (x1, y1, x1, mid, x2, mid, x2, y2)
    p = [_n(v) for v in points]
    return f"M{p[0]} {p[1]}C{p[2]} {p[3]} {p[4]} {p[5]} {p[6]} {p[7]}"


def _subtitle(node: Node) -> str:
    if node.provider != "service":
        return node.type
    count = len(node.body.get("members", []))
    owner = owner_of(node)
    return f"{owner} · {count} resources" if owner else f"{count} resources"


def _node(node: Node, b: Box, dim: bool = False) -> str:
    tech = _tech(node)
    bg, ink = TECH_COLORS[tech]
    category = category_for(node.type)
    pill = len(tech) * 6 + 10
    x, y = b.x, b.y
    stroke, fill, mark = STATUS_STYLES.get(node.status or "", ("#e2e8f0", "#ffffff", ""))
    opacity = ' opacity="0.45"' if dim else ""
    width = "2" if mark else "1"
    name = f"{mark} {node.name}" if mark else node.name
    return (
        f"<g{opacity}><title>{escape(node.label())}{f' ({node.status})' if mark else ''}</title>"
        f'<rect x="{_n(x)}" y="{_n(y)}" width="{_n(b.w)}" height="{_n(b.h)}" rx="10" fill="{fill}" stroke="{stroke}" stroke-width="{width}"/>'
        f'<rect x="{_n(x + 10)}" y="{_n(y + 9)}" width="{pill}" height="15" rx="4" fill="{bg}"/>'
        f'<text x="{_n(x + 10 + pill / 2)}" y="{_n(y + 20)}" text-anchor="middle" font-family="{MONO}" font-size="9" font-weight="600" fill="{ink}">{tech}</text>'
        f'<circle cx="{_n(x + b.w - 16 - len(category) * 6)}" cy="{_n(y + 16.5)}" r="3" fill="{CATEGORY_COLORS.get(category, "#a3a8ad")}"/>'
        f'<text x="{_n(x + b.w - 10)}" y="{_n(y + 20)}" text-anchor="end" font-family="{MONO}" font-size="10" fill="#64748b">{escape(category)}</text>'
        f'<text x="{_n(x + 10)}" y="{_n(y + 40)}" font-family="{SANS}" font-size="12" font-weight="600" fill="#0f172a">{escape(_clip(name, 26))}</text>'
        f'<text x="{_n(x + 10)}" y="{_n(y + 54)}" font-family="{MONO}" font-size="10" fill="#64748b">{escape(_clip(_subtitle(node), 28))}</text>'
        "</g>"
    )


def to_svg(graph: Graph, direction: str = "LR") -> str:
    placed = layout(graph, direction)
    top = MARGIN + (32 if graph.title else 0)
    width = placed.width + 2 * MARGIN
    diffed = any(n.status for n in graph.nodes) or any(e.status for e in graph.edges)
    height = placed.height + top + MARGIN + (28 if diffed else 0)
    if diffed:
        width = max(width, 340)
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{_n(width)}" height="{_n(height)}" viewBox="0 0 {_n(width)} {_n(height)}">',
        "<defs>",
    ]
    for kind, (color, _) in EDGE_STYLES.items():
        out.append(
            f'<marker id="arrow-{kind}" viewBox="0 0 10 12" refX="8" refY="6" markerWidth="10" markerHeight="12" '
            f'markerUnits="userSpaceOnUse" orient="auto"><path d="M3 1l5 5-5 5" fill="none" stroke="{color}" stroke-width="1.5"/></marker>'
        )
    for status, (color, _, _) in STATUS_STYLES.items():
        out.append(
            f'<marker id="arrow-{status}" viewBox="0 0 10 12" refX="8" refY="6" markerWidth="10" markerHeight="12" '
            f'markerUnits="userSpaceOnUse" orient="auto"><path d="M3 1l5 5-5 5" fill="none" stroke="{color}" stroke-width="1.5"/></marker>'
        )
    out.append("</defs>")
    out.append(f'<rect width="{_n(width)}" height="{_n(height)}" fill="#f8fafc"/>')
    if graph.title:
        out.append(f'<text x="{MARGIN}" y="{MARGIN + 8}" font-family="{SANS}" font-size="16" font-weight="600" fill="#0f172a">{escape(graph.title)}</text>')
    out.append(f'<g transform="translate({MARGIN} {top})">')
    for name, g in placed.groups:
        out.append(
            f'<rect x="{_n(g.x)}" y="{_n(g.y)}" width="{_n(g.w)}" height="{_n(g.h)}" rx="12" fill="#f1f5f9" stroke="#cbd5e1" stroke-dasharray="4 4"/>'
            f'<text x="{_n(g.x + 12)}" y="{_n(g.y + 18)}" font-family="{MONO}" font-size="10" font-weight="600" fill="#475569">{escape(_clip(name.upper(), max(8, int(g.w / 7))))}</text>'
        )
    seen: set[tuple[str, str]] = set()
    for e in sorted(graph.edges, key=lambda e: e.status is None):
        key = (e.source, e.target)
        if key in seen or e.source not in placed.nodes or e.target not in placed.nodes:
            continue
        seen.add(key)
        kind = _kind(e.kind)
        color, dash = EDGE_STYLES[kind]
        if e.status in STATUS_STYLES:
            kind, color = e.status, STATUS_STYLES[e.status][0]
        fade = ' opacity="0.35"' if diffed and not e.status else ""
        dashes = f' stroke-dasharray="{dash}"' if dash else ""
        out.append(
            f'<path d="{_edge_path(placed.nodes[e.source], placed.nodes[e.target], direction in ("TB", "BT"))}" fill="none" stroke="{color}" '
            f'stroke-width="1.5" stroke-linecap="round"{dashes}{fade} marker-end="url(#arrow-{kind})"/>'
        )
    for node in graph.nodes:
        out.append(_node(node, placed.nodes[node.id], diffed and not node.status))
    out.append("</g>")
    if diffed:
        y = height - MARGIN + 8
        for i, (status, (color, _, mark)) in enumerate(STATUS_STYLES.items()):
            out.append(f'<text x="{MARGIN + i * 100}" y="{_n(y)}" font-family="{MONO}" font-size="11" font-weight="600" fill="{color}">{mark} {status}</text>')
    out.append("</svg>")
    return "\n".join(out) + "\n"
