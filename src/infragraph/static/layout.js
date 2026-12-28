function layoutGraph(nodes, edges) {
  const ids = nodes.map((node) => node.id);
  const incoming = Object.fromEntries(ids.map((id) => [id, 0]));
  const outs = Object.fromEntries(ids.map((id) => [id, []]));
  for (const edge of edges) {
    if (!(edge.from in incoming) || !(edge.to in incoming)) continue;
    incoming[edge.to] += 1;
    outs[edge.from].push(edge.to);
  }

  const rank = {};
  const queue = ids.filter((id) => incoming[id] === 0);
  queue.forEach((id) => { rank[id] = 0; });
  const seen = new Set(queue);
  while (queue.length) {
    const id = queue.shift();
    for (const next of outs[id]) {
      rank[next] = Math.max(rank[next] || 0, (rank[id] || 0) + 1);
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  for (const id of ids) {
    if (rank[id] == null) rank[id] = 0;
  }

  const columns = {};
  for (const node of nodes) {
    const key = rank[node.id];
    (columns[key] ||= []).push(node);
  }

  const placed = {};
  const rowHeight = 72;
  const ranks = Object.keys(columns).map(Number).sort((a, b) => a - b);
  const colWidth = {};
  for (const key of ranks) {
    const longest = Math.max(...columns[key].map((node) => (node.label || node.id).length));
    colWidth[key] = Math.min(360, Math.max(200, longest * 7.6 + 28));
  }

  let x = 36;
  let maxRows = 1;
  for (const key of ranks) {
    columns[key].forEach((node, index) => {
      placed[node.id] = {
        x,
        y: 48 + index * rowHeight,
        w: colWidth[key],
        h: 44,
        node,
      };
    });
    x += colWidth[key] + 56;
    maxRows = Math.max(maxRows, columns[key].length);
  }

  return { placed, width: x + 16, height: 80 + maxRows * rowHeight };
}

if (typeof self !== "undefined" && typeof self.importScripts === "function" && typeof document === "undefined") {
  self.onmessage = (event) => {
    self.postMessage(layoutGraph(event.data.nodes || [], event.data.edges || []));
  };
}
