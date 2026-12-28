const NODE_W = 176;
const NODE_H = 84;

function rankNodes(nodes, edges) {
  const ids = nodes.map((node) => node.id);
  const incoming = new Map(ids.map((id) => [id, 0]));
  const outs = new Map(ids.map((id) => [id, []]));
  for (const edge of edges) {
    if (!incoming.has(edge.from) || !incoming.has(edge.to)) continue;
    incoming.set(edge.to, incoming.get(edge.to) + 1);
    outs.get(edge.from).push(edge.to);
  }
  const rank = new Map();
  const queue = ids.filter((id) => incoming.get(id) === 0);
  queue.forEach((id) => rank.set(id, 0));
  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i];
    for (const next of outs.get(id)) {
      if (rank.has(next)) continue;
      rank.set(next, rank.get(id) + 1);
      queue.push(next);
    }
  }
  for (const id of ids) if (!rank.has(id)) rank.set(id, 0);
  return rank;
}

function layoutColumns(nodes, edges, compact) {
  const gapX = compact ? 28 : 56;
  const gapY = compact ? 10 : 20;
  const rank = rankNodes(nodes, edges);
  const columns = [];
  for (const node of nodes) (columns[rank.get(node.id)] ||= []).push(node);
  const filled = columns.filter(Boolean);
  const maxRows = filled.length === 1 && nodes.length > 3
    ? Math.max(2, Math.ceil(Math.sqrt(nodes.length / 2)))
    : Math.max(6, Math.ceil(Math.sqrt(nodes.length) * 1.5));
  const blocks = filled.map((column) => {
    const lanes = Math.ceil(column.length / maxRows);
    return { column, lanes, rows: Math.ceil(column.length / lanes) };
  });
  const rows = Math.max(1, ...blocks.map((block) => block.rows));
  const height = rows * NODE_H + (rows - 1) * gapY;
  const placed = {};
  let x = 0;
  for (const { column, lanes, rows: blockRows } of blocks) {
    const columnHeight = blockRows * NODE_H + (blockRows - 1) * gapY;
    const top = (height - columnHeight) / 2;
    column.forEach((node, index) => {
      placed[node.id] = {
        x: x + (index % lanes) * (NODE_W + gapY),
        y: top + Math.floor(index / lanes) * (NODE_H + gapY),
        w: NODE_W,
        h: NODE_H,
        node,
      };
    });
    x += lanes * NODE_W + (lanes - 1) * gapY + gapX;
  }
  return { placed, groups: [], width: blocks.length ? x - gapX : 0, height };
}

function layoutGroups(nodes, edges, compact) {
  const gap = compact ? 20 : 28;
  const between = compact ? 16 : 32;
  const pad = 16;
  const byGroup = new Map();
  for (const node of nodes) {
    const key = node.group || "Other";
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(node);
  }
  const rank = rankNodes(nodes, edges);
  const placed = {};
  const groups = [];
  const limit = 900;
  let x = 0;
  let y = 10;
  let rowHeight = 0;
  let width = 0;
  for (const [name, members] of byGroup) {
    members.sort((a, b) => rank.get(a.id) - rank.get(b.id));
    const cols = members.length > 12 ? 4 : Math.min(members.length, members.length > 4 ? 3 : 2);
    const rows = Math.ceil(members.length / cols);
    const w = pad * 2 + cols * NODE_W + (cols - 1) * gap;
    const h = 24 + pad + rows * NODE_H + (rows - 1) * gap;
    if (x > 0 && x + w > limit) {
      x = 0;
      y += rowHeight + between + 10;
      rowHeight = 0;
    }
    members.forEach((node, index) => {
      placed[node.id] = {
        x: x + pad + (index % cols) * (NODE_W + gap),
        y: y + 24 + Math.floor(index / cols) * (NODE_H + gap),
        w: NODE_W,
        h: NODE_H,
        node,
      };
    });
    groups.push({ name, x, y, w, h });
    width = Math.max(width, x + w);
    rowHeight = Math.max(rowHeight, h);
    x += w + between;
  }
  return { placed, groups, width, height: y + rowHeight };
}

function layoutGraph(nodes, edges, compact) {
  const grouped = nodes.some((node) => node.group);
  return grouped ? layoutGroups(nodes, edges, compact) : layoutColumns(nodes, edges, compact);
}

if (typeof self !== "undefined" && typeof self.importScripts === "function" && typeof document === "undefined") {
  self.onmessage = (event) => {
    self.postMessage(layoutGraph(event.data.nodes || [], event.data.edges || [], event.data.compact));
  };
}
