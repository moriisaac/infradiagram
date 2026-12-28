"""Layered layout for static diagrams. Mirrors static/diagram-layout.js."""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass

from infragraph.grouping import category_for
from infragraph.model import Edge, Graph, Node

NODE_W = 196
NODE_H = 64
GAP_MAIN = 64
GAP_CROSS = 18
GAP_BLOCK = 44
MAX_ROWS = 8

DIRECTIONS = ("LR", "RL", "TB", "BT")

KIND_TIERS = {
    **dict.fromkeys(("Gateway", "GatewayClass", "Ingress", "IngressRoute", "HTTPRoute", "GRPCRoute", "TCPRoute", "TLSRoute"), 0),
    **dict.fromkeys(("Middleware", "ReferenceGrant"), 1),
    **dict.fromkeys(("Service", "ScaledObject", "ScaledJob", "HorizontalPodAutoscaler"), 2),
    **dict.fromkeys(("Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Pod", "Job", "CronJob"), 3),
    **dict.fromkeys(("RoleBinding", "ClusterRoleBinding", "NetworkPolicy"), 4),
    **dict.fromkeys(("ServiceAccount", "Role", "ClusterRole", "ConfigMap", "Secret", "PersistentVolumeClaim", "TriggerAuthentication"), 5),
    "Namespace": 6,
}
CATEGORY_TIERS = {
    "Network": 1, "Scaling": 2, "Compute": 3, "Messaging": 4, "Database": 5,
    "Storage": 5, "Config": 5, "Security": 5, "Other": 4,
}


@dataclass
class Box:
    x: float
    y: float
    w: float
    h: float


@dataclass
class Layout:
    nodes: dict[str, Box]
    groups: list[tuple[str, Box]]
    width: float
    height: float


def tier_of(node: Node) -> int:
    if node.provider != "kubernetes":
        return 0
    if node.type in KIND_TIERS:
        return KIND_TIERS[node.type]
    return CATEGORY_TIERS.get(category_for(node.type), 4)


def _components(nodes: list[Node], edges: list[Edge]) -> list[list[Node]]:
    parent = {n.id: n.id for n in nodes}

    def root(i: str) -> str:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for e in edges:
        if e.source in parent and e.target in parent:
            parent[root(e.source)] = root(e.target)
    groups: dict[str, list[Node]] = {}
    for n in nodes:
        groups.setdefault(root(n.id), []).append(n)
    return list(groups.values())


def _columns(nodes: list[Node], edges: list[Edge]) -> list[list[Node]]:
    tier = {n.id: tier_of(n) for n in nodes}
    outs: dict[str, list[str]] = {n.id: [] for n in nodes}
    ins: dict[str, list[str]] = {n.id: [] for n in nodes}
    for e in edges:
        if e.source not in tier or e.target not in tier or e.source == e.target:
            continue
        a, b = (e.source, e.target) if tier[e.source] <= tier[e.target] else (e.target, e.source)
        outs[a].append(b)
        ins[b].append(a)

    order = sorted(tier, key=lambda i: tier[i])
    pending = {i: len(ins[i]) for i in order}
    queue = deque(i for i in order if pending[i] == 0)
    column: dict[str, int] = {}
    while queue:
        i = queue.popleft()
        col = tier[i] * 1000
        for prev in ins[i]:
            if prev in column:
                col = max(col, column[prev] + 1)
        column[i] = col
        for nxt in outs[i]:
            pending[nxt] -= 1
            if pending[nxt] == 0:
                queue.append(nxt)
    for i in order:
        column.setdefault(i, tier[i] * 1000)

    index = {key: n for n, key in enumerate(sorted(set(column.values())))}
    columns: list[list[Node]] = [[] for _ in index]
    for n in nodes:
        columns[index[column[n.id]]].append(n)

    row: dict[str, int] = {}
    for c, members in enumerate(columns):
        if c:
            def weight(n: Node) -> float:
                rows = [row[p] for p in ins[n.id] if p in row]
                return sum(rows) / len(rows) if rows else math.inf
            members.sort(key=weight)
        for r, n in enumerate(members):
            row[n.id] = r
    return columns


class _Block:
    def __init__(self, placed: dict[str, tuple[float, float]], w: float, h: float):
        self.placed, self.w, self.h = placed, w, h
        self.x = self.y = 0.0


def _place(columns: list[list[Node]], vertical: bool, max_rows: int) -> _Block:
    main, cross = (NODE_H, NODE_W) if vertical else (NODE_W, NODE_H)
    gap_main, gap_cross = (GAP_MAIN - 16, GAP_CROSS + 6) if vertical else (GAP_MAIN, GAP_CROSS)
    spans = []
    for members in columns:
        lanes = math.ceil(len(members) / max_rows)
        spans.append((members, lanes, math.ceil(len(members) / lanes)))
    rows = max(r for _, _, r in spans)
    extent = rows * cross + (rows - 1) * gap_cross
    placed: dict[str, tuple[float, float]] = {}
    offset = 0.0
    for members, lanes, count in spans:
        start = (extent - (count * cross + (count - 1) * gap_cross)) / 2
        for i, n in enumerate(members):
            m = offset + (i % lanes) * (main + GAP_CROSS)
            c = start + (i // lanes) * (cross + gap_cross)
            placed[n.id] = (c, m) if vertical else (m, c)
        offset += lanes * main + (lanes - 1) * GAP_CROSS + gap_main
    length = offset - gap_main
    return _Block(placed, extent, length) if vertical else _Block(placed, length, extent)


def _pack(blocks: list[_Block], gap: float, minimum: float = 0) -> tuple[float, float]:
    if not blocks:
        return 0, 0
    area = sum(b.w * b.h for b in blocks)
    limit = max(minimum, max(b.w for b in blocks), math.sqrt(area) * 1.4)
    x = y = row_h = width = 0.0
    for b in blocks:
        if x > 0 and x + b.w > limit:
            x = 0
            y += row_h + gap
            row_h = 0
        b.x, b.y = x, y
        width = max(width, x + b.w)
        row_h = max(row_h, b.h)
        x += b.w + gap
    return width, y + row_h


def _flow(nodes: list[Node], edges: list[Edge], vertical: bool) -> _Block:
    parts = _components(nodes, edges)
    linked = sorted((p for p in parts if len(p) > 1), key=len, reverse=True)
    loose = [p[0] for p in parts if len(p) == 1]
    edges_of: dict[str, list[Edge]] = {}
    for e in edges:
        edges_of.setdefault(e.source, []).append(e)
    max_rows = 5 if vertical else MAX_ROWS
    blocks = [
        _place(_columns(p, [e for n in p for e in edges_of.get(n.id, [])]), vertical, max_rows)
        for p in linked
    ]
    if loose:
        rows = max(3, math.ceil(math.sqrt(len(loose) / 2)))
        blocks.append(_place(_columns(loose, []), vertical, rows))
    w, h = _pack(blocks, GAP_BLOCK)
    placed = {i: (x + b.x, y + b.y) for b in blocks for i, (x, y) in b.placed.items()}
    return _Block(placed, w, h)


def layout(graph: Graph, direction: str = "LR") -> Layout:
    if direction not in DIRECTIONS:
        raise ValueError("direction must be LR, RL, TB, or BT")
    vertical = direction in ("TB", "BT")
    groups: list[tuple[str, Box]] = []

    if any(n.group for n in graph.nodes):
        by_group: dict[str, list[Node]] = {}
        for n in graph.nodes:
            by_group.setdefault(n.group or "Other", []).append(n)
        owner = {n.id: n.group or "Other" for n in graph.nodes}
        inner: dict[str, list[Edge]] = {}
        for e in graph.edges:
            key = owner.get(e.source)
            if key is not None and key == owner.get(e.target):
                inner.setdefault(key, []).append(e)
        names = sorted(by_group, key=lambda g: (g == "Other", min(tier_of(n) for n in by_group[g]), g))
        pad, head = 16, 28
        blocks = []
        for name in names:
            flow = _mirror(_flow(by_group[name], inner.get(name, []), vertical), direction)
            blocks.append(_Block({i: (x + pad, y + head) for i, (x, y) in flow.placed.items()}, flow.w + 2 * pad, flow.h + head + pad))
        width, height = _pack(blocks, 36, 900)
        placed = {}
        for name, b in zip(names, blocks):
            groups.append((name, Box(b.x, b.y, b.w, b.h)))
            placed.update({i: (x + b.x, y + b.y) for i, (x, y) in b.placed.items()})
    else:
        flow = _mirror(_flow(graph.nodes, graph.edges, vertical), direction)
        placed, width, height = flow.placed, flow.w, flow.h

    boxes = {i: Box(x, y, NODE_W, NODE_H) for i, (x, y) in placed.items()}
    return Layout(boxes, groups, width, height)


def _mirror(block: _Block, direction: str) -> _Block:
    if direction == "RL":
        block.placed = {i: (block.w - x - NODE_W, y) for i, (x, y) in block.placed.items()}
    elif direction == "BT":
        block.placed = {i: (x, block.h - y - NODE_H) for i, (x, y) in block.placed.items()}
    return block
