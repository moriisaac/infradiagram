"""Plain-language summaries of an infrastructure diff."""

from __future__ import annotations

import json
from dataclasses import asdict

from infragraph.diff import ADDED, MODIFIED, REMOVED, Change, Diff, NodeChange
from infragraph.model import Graph
from infragraph.render.mermaid import to_mermaid

MAX_ITEMS = 30
MAX_FIELDS = 5
MAX_MERMAID_NODES = 60
VERBS = {ADDED: "Adds", REMOVED: "Removes", MODIFIED: "Changes"}


def _code(text: str) -> str:
    return "`" + text.replace("`", "'") + "`"


def _field(change: Change) -> str:
    if change.before is None:
        return f"sets {_code(change.path)} to {_code(change.after or '')}"
    if change.after is None:
        return f"drops {_code(change.path)}"
    if change.before == change.after:
        return f"updates {_code(change.path)}"
    return f"changes {_code(change.path)} from {_code(change.before)} to {_code(change.after)}"


def _node_line(node: NodeChange) -> str:
    line = f"- {VERBS[node.status]} {_code(node.label)}"
    if node.changes:
        shown = [_field(c) for c in node.changes[:MAX_FIELDS]]
        extra = len(node.changes) - MAX_FIELDS
        if extra > 0:
            shown.append(f"and {extra} more field{'s' if extra != 1 else ''}")
        line += ": " + "; ".join(shown)
    return line


def to_markdown(diff: Diff, diagram: Graph | None = None, direction: str = "LR") -> str:
    if diff.empty:
        return "### Infrastructure changes\n\nNo infrastructure changes.\n"
    counts = ", ".join(f"{diff.count(s)} {s}" for s in (ADDED, MODIFIED, REMOVED) if diff.count(s))
    lines = ["### Infrastructure changes", "", counts or "Only connections changed.", ""]
    ordered = sorted(diff.nodes, key=lambda n: ((ADDED, MODIFIED, REMOVED).index(n.status), n.label))
    lines += [_node_line(n) for n in ordered[:MAX_ITEMS]]
    if len(ordered) > MAX_ITEMS:
        lines.append(f"- …and {len(ordered) - MAX_ITEMS} more resources")

    labels = {n.id: n.label() for n in diff.graph.nodes}
    status = {n.id: n.status for n in diff.nodes}
    rewired = [e for e in diff.edges if status.get(e.source) not in (ADDED, REMOVED) and status.get(e.target) not in (ADDED, REMOVED)]
    if rewired:
        lines += ["", "**Connections**", ""]
        for e in rewired[:MAX_ITEMS]:
            verb = "now uses" if e.status == ADDED else "no longer uses"
            lines.append(f"- {_code(labels.get(e.source, e.source))} {verb} {_code(labels.get(e.target, e.target))}")
        if len(rewired) > MAX_ITEMS:
            lines.append(f"- …and {len(rewired) - MAX_ITEMS} more connections")

    if diagram is not None and 0 < len(diagram.nodes) <= MAX_MERMAID_NODES:
        lines += ["", "```mermaid", to_mermaid(diagram, direction).rstrip(), "```"]
    return "\n".join(lines) + "\n"


def to_diff_json(diff: Diff) -> str:
    return json.dumps({"nodes": [asdict(n) for n in diff.nodes], "edges": [asdict(e) for e in diff.edges]}, indent=2) + "\n"
