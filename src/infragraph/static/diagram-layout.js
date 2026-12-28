const NODE_W = 176;
const NODE_H = 84;

const KIND_TIERS = {
  Gateway: 0, GatewayClass: 0, Ingress: 0, IngressRoute: 0, HTTPRoute: 0, GRPCRoute: 0, TCPRoute: 0,
  TLSRoute: 0, Middleware: 1, ReferenceGrant: 1,
  Service: 2, ScaledObject: 2, ScaledJob: 2, HorizontalPodAutoscaler: 2,
  Deployment: 3, StatefulSet: 3, DaemonSet: 3, ReplicaSet: 3, Pod: 3, Job: 3, CronJob: 3,
  RoleBinding: 4, ClusterRoleBinding: 4, NetworkPolicy: 4,
  ServiceAccount: 5, Role: 5, ClusterRole: 5, ConfigMap: 5, Secret: 5, PersistentVolumeClaim: 5,
  TriggerAuthentication: 5, Namespace: 6,
};

const CATEGORY_TIERS = {
  Network: 1, Scaling: 2, Compute: 3, Messaging: 4, Database: 5, Storage: 5, Config: 5, Security: 5, Other: 4,
};

function tierOf(node) {
  if (node.provider !== "kubernetes") return 0;
  if (node.type in KIND_TIERS) return KIND_TIERS[node.type];
  return CATEGORY_TIERS[node.category] ?? 4;
}

function components(nodes, edges) {
  const parent = new Map(nodes.map((node) => [node.id, node.id]));
  const root = (id) => {
    while (parent.get(id) !== id) {
      parent.set(id, parent.get(parent.get(id)));
      id = parent.get(id);
    }
    return id;
  };
  for (const edge of edges) {
    if (parent.has(edge.from) && parent.has(edge.to)) parent.set(root(edge.from), root(edge.to));
  }
  const groups = new Map();
  for (const node of nodes) {
    const key = root(node.id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(node);
  }
  return Array.from(groups.values());
}

function flowColumns(nodes, edges) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const tier = new Map(nodes.map((node) => [node.id, tierOf(node)]));
  const outs = new Map(nodes.map((node) => [node.id, []]));
  const ins = new Map(nodes.map((node) => [node.id, []]));
  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to) || edge.from === edge.to) continue;
    // Keep links flowing left to right even when the source is a later tier.
    const [a, b] = tier.get(edge.from) <= tier.get(edge.to) ? [edge.from, edge.to] : [edge.to, edge.from];
    outs.get(a).push(b);
    ins.get(b).push(a);
  }
  const order = nodes.map((node) => node.id).sort((a, b) => tier.get(a) - tier.get(b));
  const column = new Map();
  const pending = new Map(order.map((id) => [id, ins.get(id).length]));
  const queue = order.filter((id) => pending.get(id) === 0);
  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i];
    let col = tier.get(id) * 100;
    for (const prev of ins.get(id)) if (column.has(prev)) col = Math.max(col, column.get(prev) + 1);
    column.set(id, col);
    for (const next of outs.get(id)) {
      pending.set(next, pending.get(next) - 1);
      if (pending.get(next) === 0) queue.push(next);
    }
  }
  for (const id of order) if (!column.has(id)) column.set(id, tier.get(id) * 100);

  const keys = Array.from(new Set(column.values())).sort((a, b) => a - b);
  const columns = keys.map(() => []);
  const index = new Map(keys.map((key, i) => [key, i]));
  for (const node of nodes) columns[index.get(column.get(node.id))].push(node);

  const row = new Map();
  columns.forEach((members, i) => {
    if (i > 0) {
      const weight = (node) => {
        const rows = ins.get(node.id).filter((id) => row.has(id)).map((id) => row.get(id));
        return rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : Infinity;
      };
      members.sort((a, b) => weight(a) - weight(b));
    }
    members.forEach((node, r) => row.set(node.id, r));
  });
  return columns;
}

function placeColumns(columns, compact, maxRows, direction = "LR") {
  const vertical = direction === "TB" || direction === "BT";
  const main = vertical ? NODE_H : NODE_W;
  const cross = vertical ? NODE_W : NODE_H;
  const gapMain = (compact ? 32 : 64) - (vertical ? 12 : 0);
  const gapCross = (compact ? 10 : 18) + (vertical ? 6 : 0);
  const limit = vertical ? Math.max(2, Math.ceil(maxRows / 2)) : maxRows;
  const blocks = columns.map((members) => {
    const lanes = Math.ceil(members.length / limit);
    return { members, lanes, rows: Math.ceil(members.length / lanes) };
  });
  const rows = Math.max(1, ...blocks.map((block) => block.rows));
  const extent = rows * cross + (rows - 1) * gapCross;
  const placed = {};
  let offset = 0;
  for (const { members, lanes, rows: blockRows } of blocks) {
    const start = (extent - (blockRows * cross + (blockRows - 1) * gapCross)) / 2;
    members.forEach((node, i) => {
      const m = offset + (i % lanes) * (main + gapCross);
      const c = start + Math.floor(i / lanes) * (cross + gapCross);
      placed[node.id] = { x: vertical ? c : m, y: vertical ? m : c, w: NODE_W, h: NODE_H, node };
    });
    offset += lanes * main + (lanes - 1) * gapCross + gapMain;
  }
  const length = blocks.length ? offset - gapMain : 0;
  const width = vertical ? extent : length;
  const height = vertical ? length : extent;
  for (const item of Object.values(placed)) {
    if (direction === "RL") item.x = width - item.x - NODE_W;
    if (direction === "BT") item.y = height - item.y - NODE_H;
  }
  return { placed, width, height };
}

function shift(placed, dx, dy, into) {
  for (const [id, item] of Object.entries(placed)) into[id] = { ...item, x: item.x + dx, y: item.y + dy };
}

function pack(items, limit, gapX, gapY) {
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let width = 0;
  for (const item of items) {
    if (x > 0 && x + item.width > limit) {
      x = 0;
      y += rowHeight + gapY;
      rowHeight = 0;
    }
    item.x = x;
    item.y = y;
    width = Math.max(width, x + item.width);
    rowHeight = Math.max(rowHeight, item.height);
    x += item.width + gapX;
  }
  return { width, height: y + rowHeight };
}

function layoutFlow(nodes, edges, compact, direction) {
  const parts = components(nodes, edges);
  const linked = parts.filter((part) => part.length > 1).sort((a, b) => b.length - a.length);
  const loose = parts.filter((part) => part.length === 1).map((part) => part[0]);
  const edgesOf = new Map();
  for (const edge of edges) {
    if (!edgesOf.has(edge.from)) edgesOf.set(edge.from, []);
    edgesOf.get(edge.from).push(edge);
  }
  const items = linked.map((part) => placeColumns(flowColumns(part, part.flatMap((node) => edgesOf.get(node.id) || [])), compact, 8, direction));
  if (loose.length) {
    const columns = flowColumns(loose, []);
    const rows = Math.max(3, Math.ceil(Math.sqrt(loose.length / 2)));
    items.push(placeColumns(columns, compact, rows, direction));
  }
  const area = items.reduce((sum, item) => sum + item.width * item.height, 0);
  const widest = Math.max(0, ...items.map((item) => item.width));
  const gap = compact ? 28 : 48;
  const size = pack(items, Math.max(widest, Math.sqrt(area) * 1.4), gap, gap);
  const placed = {};
  for (const item of items) shift(item.placed, item.x, item.y, placed);
  return { placed, groups: [], ...size };
}

function layoutGroups(nodes, edges, compact, direction) {
  const pad = 16;
  const byGroup = new Map();
  for (const node of nodes) {
    const key = node.group || "Other";
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(node);
  }
  const owner = new Map(nodes.map((node) => [node.id, node.group || "Other"]));
  const inner = new Map();
  for (const edge of edges) {
    const key = owner.get(edge.from);
    if (key === undefined || key !== owner.get(edge.to)) continue;
    if (!inner.has(key)) inner.set(key, []);
    inner.get(key).push(edge);
  }
  const boxes = Array.from(byGroup, ([name, members]) => {
    const flow = layoutFlow(members, inner.get(name) || [], compact, direction);
    const tier = members.reduce((low, node) => Math.min(low, tierOf(node)), Infinity);
    return { name, flow, tier, width: flow.width + pad * 2, height: flow.height + 24 + pad };
  });
  boxes.sort((a, b) => (a.name === "Other") - (b.name === "Other") || a.tier - b.tier);
  const area = boxes.reduce((sum, box) => sum + box.width * box.height, 0);
  const widest = Math.max(0, ...boxes.map((box) => box.width));
  const gap = compact ? 20 : 36;
  const size = pack(boxes, Math.max(widest, 900, Math.sqrt(area) * 1.4), gap, gap + 10);
  const placed = {};
  const groups = boxes.map((box) => {
    shift(box.flow.placed, box.x + pad, box.y + 10 + 24, placed);
    return { name: box.name, x: box.x, y: box.y + 10, w: box.width, h: box.height };
  });
  return { placed, groups, width: size.width, height: size.height + 10 };
}

function layoutClusters(nodes, edges, compact) {
  const gap = compact ? 40 : 80;
  const w = 208;
  const h = 114;
  const limit = Math.max(3, Math.ceil(Math.sqrt(nodes.length)));
  const columns = [];
  if (edges.length) {
    for (const column of flowColumns(nodes, edges)) {
      for (let i = 0; i < column.length; i += limit) columns.push(column.slice(i, i + limit));
    }
  } else {
    const cols = Math.max(1, Math.ceil(Math.sqrt(nodes.length * 1.5)));
    for (let c = 0; c < cols; c += 1) columns.push(nodes.filter((_, i) => i % cols === c));
  }
  const placed = {};
  const rows = Math.max(...columns.map((column) => column.length));
  const height = rows * h + (rows - 1) * gap;
  columns.forEach((column, c) => {
    const top = edges.length ? (height - (column.length * h + (column.length - 1) * gap)) / 2 : 0;
    column.forEach((node, r) => {
      placed[node.id] = { x: c * (w + gap), y: top + r * (h + gap), w, h, node };
    });
  });
  return { placed, groups: [], width: columns.length * w + (columns.length - 1) * gap, height };
}

function layoutGraph(nodes, edges, compact, direction = "LR") {
  if (nodes.length && nodes[0].cluster !== undefined) return layoutClusters(nodes, edges, compact);
  const grouped = nodes.some((node) => node.group);
  return grouped ? layoutGroups(nodes, edges, compact, direction) : layoutFlow(nodes, edges, compact, direction);
}

if (typeof self !== "undefined" && typeof self.importScripts === "function" && typeof document === "undefined") {
  self.onmessage = (event) => {
    self.postMessage(layoutGraph(event.data.nodes || [], event.data.edges || [], event.data.compact, event.data.direction));
  };
}
