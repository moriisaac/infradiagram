const files = new Map();
const statusEl = document.getElementById("status");
const diagramEl = document.getElementById("diagram");
const warningsEl = document.getElementById("warnings");
const resourcesEl = document.getElementById("resources");
const fileListEl = document.getElementById("file-list");
const fileEmptyEl = document.getElementById("file-empty");
const exportActions = document.getElementById("export-actions");
const mermaidSource = document.getElementById("mermaid-source");
const detailEl = document.getElementById("detail");
const vizTools = document.getElementById("viz-tools");

let lastMermaid = "";
let lastDot = "";
let lastGraph = null;
let view = { x: 0, y: 0, scale: 1 };
let selectedId = null;
let drag = null;
let activeSample = null;

function markSample(id) {
  activeSample = id;
  document.querySelectorAll("#samples .sample").forEach((button) => {
    const on = button.dataset.sample === id;
    button.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

function face(action) {
  const api = window.infradiagramFace;
  if (api && typeof api[action] === "function") api[action]();
}

function setStatus(text, isError) {
  statusEl.hidden = false;
  statusEl.textContent = text;
  statusEl.classList.toggle("error", Boolean(isError));
  if (isError) face("fail");
}

function renderFileList() {
  fileListEl.innerHTML = "";
  fileEmptyEl.hidden = files.size > 0;
  for (const path of files.keys()) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = path;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => {
      files.delete(path);
      renderFileList();
    });
    li.append(name, remove);
    fileListEl.append(li);
  }
}

function addFile(path, content) {
  const clean = path.replace(/\\/g, "/").split("/").filter((part) => part && part !== "." && part !== "..").join("/");
  if (!clean) return;
  files.set(clean, content);
  markSample(null);
  renderFileList();
}

function setPickerStatus(id, text) {
  const status = document.getElementById(id);
  if (status) status.textContent = text;
}

async function readInput(input, useRelative, statusId) {
  const chosen = Array.from(input.files || []);
  for (const file of chosen) {
    const path = useRelative && file.webkitRelativePath ? file.webkitRelativePath : file.name;
    addFile(path, await file.text());
  }
  if (chosen.length) {
    const noun = chosen.length === 1 ? "file" : "files";
    setPickerStatus(statusId, `${chosen.length} ${noun} added`);
    face("listen");
  }
  input.value = "";
}

async function loadSamples() {
  const res = await fetch("/api/samples");
  const data = await res.json();
  const box = document.getElementById("samples");
  for (const sample of data.samples) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sample";
    button.dataset.sample = sample.id;
    button.setAttribute("aria-pressed", "false");
    const name = document.createElement("span");
    name.className = "sample-name";
    name.textContent = sample.label;
    const detail = document.createElement("span");
    detail.className = "sample-detail";
    detail.textContent = sample.detail || "";
    button.append(name, detail);
    button.addEventListener("click", async () => {
      setStatus("Loading sample…", false);
      face("listen");
      button.disabled = true;
      const sampleRes = await fetch(`/api/samples/${sample.id}`);
      button.disabled = false;
      if (!sampleRes.ok) {
        setStatus("Could not load that sample.", true);
        return;
      }
      const payload = await sampleRes.json();
      files.clear();
      for (const file of payload.files) addFile(file.path, file.content);
      markSample(sample.id);
      await draw();
    });
    box.append(button);
  }
}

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

function svgEl(name, attrs) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs || {})) el.setAttribute(key, value);
  return el;
}

function neighbors(id, edges) {
  const set = new Set([id]);
  for (const edge of edges) {
    if (edge.from === id) set.add(edge.to);
    if (edge.to === id) set.add(edge.from);
  }
  return set;
}

function applyView(svg) {
  const world = svg.querySelector(".world");
  if (world) world.setAttribute("transform", `translate(${view.x} ${view.y}) scale(${view.scale})`);
}

function fitView(svg, width, height) {
  const box = diagramEl.getBoundingClientRect();
  const scale = Math.min((box.width - 24) / width, (box.height - 24) / height, 1.2);
  // Keep labels readable. A wide diagram can be panned instead of shrunk.
  view.scale = Math.max(1.15, scale || 1);
  view.x = 16;
  view.y = 16;
  applyView(svg);
}

function showDetail(node, edges) {
  if (!node) {
    detailEl.hidden = true;
    detailEl.innerHTML = "";
    return;
  }
  const outgoing = edges.filter((edge) => edge.from === node.id).map((edge) => edge.to);
  const incoming = edges.filter((edge) => edge.to === node.id).map((edge) => edge.from);
  detailEl.hidden = false;
  detailEl.innerHTML = "";
  const title = document.createElement("strong");
  title.textContent = node.label;
  const meta = document.createElement("p");
  meta.textContent = `${node.type} in ${node.source}`;
  detailEl.append(title, meta);
  const tags = Object.entries(node.tags || {});
  if (tags.length) {
    const tagLine = document.createElement("p");
    tagLine.textContent = tags.map(([key, value]) => `${key}=${value}`).join("  ");
    detailEl.append(tagLine);
  }
  const links = document.createElement("p");
  links.textContent = `Uses: ${outgoing.join(", ") || "none"}. Used by: ${incoming.join(", ") || "none"}.`;
  detailEl.append(links);
}

function paintSelection(svg) {
  if (!lastGraph) return;
  const near = selectedId ? neighbors(selectedId, lastGraph.edges) : null;
  svg.querySelectorAll(".node").forEach((nodeEl) => {
    const id = nodeEl.getAttribute("data-id");
    nodeEl.classList.toggle("selected", id === selectedId);
    nodeEl.classList.toggle("dim", Boolean(near) && !near.has(id));
  });
  svg.querySelectorAll(".edge").forEach((edgeEl) => {
    const from = edgeEl.getAttribute("data-from");
    const to = edgeEl.getAttribute("data-to");
    const active = !selectedId || from === selectedId || to === selectedId;
    edgeEl.classList.toggle("dim", !active);
  });
  const node = (lastGraph.nodes || []).find((item) => item.id === selectedId);
  showDetail(node, lastGraph.edges || []);
}

function renderGraph(data) {
  lastGraph = data;
  selectedId = null;
  const nodes = data.nodes || [];
  const edges = data.edges || [];
  const { placed, width, height } = layoutGraph(nodes, edges);

  const svg = svgEl("svg", { role: "img", "aria-label": "Infrastructure diagram" });
  const world = svgEl("g", { class: "world" });

  const groups = {};
  for (const item of Object.values(placed)) {
    if (!item.node.group) continue;
    (groups[item.node.group] ||= []).push(item);
  }
  for (const [name, items] of Object.entries(groups)) {
    const minX = Math.min(...items.map((item) => item.x)) - 14;
    const minY = Math.min(...items.map((item) => item.y)) - 28;
    const maxX = Math.max(...items.map((item) => item.x + item.w)) + 14;
    const maxY = Math.max(...items.map((item) => item.y + item.h)) + 14;
    const group = svgEl("g", { class: "group" });
    group.append(svgEl("rect", { x: minX, y: minY, width: maxX - minX, height: maxY - minY }));
    const label = svgEl("text", { x: minX + 8, y: minY + 16 });
    label.textContent = name;
    group.append(label);
    world.append(group);
  }

  for (const edge of edges) {
    const from = placed[edge.from];
    const to = placed[edge.to];
    if (!from || !to) continue;
    const x1 = from.x + from.w;
    const y1 = from.y + from.h / 2;
    const x2 = to.x;
    const y2 = to.y + to.h / 2;
    const mid = (x1 + x2) / 2;
    const path = svgEl("path", {
      class: edge.kind === "depends_on" ? "edge depends" : "edge",
      d: `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`,
      "data-from": edge.from,
      "data-to": edge.to,
    });
    world.append(path);
  }

  for (const item of Object.values(placed)) {
    const group = svgEl("g", { class: "node", "data-id": item.node.id });
    group.append(svgEl("rect", { x: item.x, y: item.y, width: item.w, height: item.h }));
    const label = svgEl("text", { x: item.x + 10, y: item.y + 26 });
    label.textContent = item.node.label || item.node.id;
    group.append(label);
    group.addEventListener("click", (event) => {
      event.stopPropagation();
      selectedId = selectedId === item.node.id ? null : item.node.id;
      paintSelection(svg);
    });
    world.append(group);
  }

  svg.append(world);
  diagramEl.innerHTML = "";
  diagramEl.append(svg);
  diagramEl.hidden = false;
  vizTools.hidden = false;
  fitView(svg, width, height);
  showDetail(null, edges);

  svg.addEventListener("click", () => {
    selectedId = null;
    paintSelection(svg);
  });
}

function bindCanvas() {
  diagramEl.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".node")) return;
    drag = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y };
    diagramEl.classList.add("dragging");
    diagramEl.setPointerCapture(event.pointerId);
  });
  diagramEl.addEventListener("pointermove", (event) => {
    if (!drag) return;
    view.x = drag.vx + (event.clientX - drag.x);
    view.y = drag.vy + (event.clientY - drag.y);
    const svg = diagramEl.querySelector("svg");
    if (svg) applyView(svg);
  });
  const endDrag = () => {
    drag = null;
    diagramEl.classList.remove("dragging");
  };
  diagramEl.addEventListener("pointerup", endDrag);
  diagramEl.addEventListener("pointercancel", endDrag);
  diagramEl.addEventListener("wheel", (event) => {
    event.preventDefault();
    const svg = diagramEl.querySelector("svg");
    if (!svg) return;
    const next = view.scale * (event.deltaY < 0 ? 1.08 : 0.92);
    view.scale = Math.min(2.4, Math.max(0.3, next));
    applyView(svg);
  }, { passive: false });
}

async function draw() {
  if (files.size === 0) {
    setStatus("Add a file or load a sample first.", true);
    return;
  }
  setStatus("Reading files…", false);
  face("work");
  diagramEl.hidden = true;
  warningsEl.hidden = true;
  exportActions.hidden = true;
  vizTools.hidden = true;
  detailEl.hidden = true;
  document.getElementById("resources-heading").hidden = true;
  resourcesEl.innerHTML = "";

  const body = {
    files: Array.from(files.entries()).map(([path, content]) => ({ path, content })),
    group_by: document.getElementById("group-by").value || null,
  };

  let res;
  try {
    res = await fetch("/api/render", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    setStatus("The diagram service did not respond.", true);
    return;
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data.detail || "Could not draw that input.";
    setStatus(typeof detail === "string" ? detail : "Could not draw that input.", true);
    return;
  }

  lastMermaid = data.mermaid || "";
  lastDot = data.dot || "";
  mermaidSource.textContent = lastMermaid;

  try {
    renderGraph(data);
    statusEl.hidden = true;
    face("ok");
  } catch (err) {
    setStatus("The resources were read, but the diagram could not be drawn.", true);
    mermaidSource.hidden = false;
  }

  if (data.warnings && data.warnings.length) {
    warningsEl.hidden = false;
    warningsEl.textContent = data.warnings.join(" ");
  }

  document.getElementById("resources-heading").hidden = false;
  for (const node of data.nodes || []) {
    const li = document.createElement("li");
    li.textContent = `${node.label}  ${node.source}`;
    li.addEventListener("click", () => {
      selectedId = node.id;
      const svg = diagramEl.querySelector("svg");
      if (svg) paintSelection(svg);
    });
    resourcesEl.append(li);
  }
  exportActions.hidden = false;
}

function download(filename, text) {
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

document.getElementById("file-input").addEventListener("change", (event) => readInput(event.target, false, "file-status"));
document.getElementById("folder-input").addEventListener("change", (event) => readInput(event.target, true, "folder-status"));
document.getElementById("add-paste").addEventListener("click", () => {
  const name = document.getElementById("paste-name").value.trim() || "main.tf";
  const content = document.getElementById("paste").value;
  if (!content.trim()) {
    setStatus("Paste some infrastructure code first.", true);
    return;
  }
  addFile(name, content);
  face("listen");
  setStatus("File added. Draw the diagram when the list looks right.", false);
});
document.getElementById("draw").addEventListener("click", draw);
document.getElementById("clear").addEventListener("click", () => {
  files.clear();
  markSample(null);
  renderFileList();
  setPickerStatus("file-status", "None chosen");
  setPickerStatus("folder-status", "None chosen");
  diagramEl.hidden = true;
  diagramEl.innerHTML = "";
  warningsEl.hidden = true;
  resourcesEl.innerHTML = "";
  exportActions.hidden = true;
  vizTools.hidden = true;
  detailEl.hidden = true;
  document.getElementById("resources-heading").hidden = true;
  mermaidSource.hidden = true;
  setStatus("Load a sample or add files to draw a diagram.", false);
  face("idle");
});
document.getElementById("group-by").addEventListener("change", () => {
  if (files.size) draw();
});
document.getElementById("copy-mermaid").addEventListener("click", async () => {
  await navigator.clipboard.writeText(lastMermaid);
});
document.getElementById("download-mermaid").addEventListener("click", () => download("infradiagram.mmd", lastMermaid));
document.getElementById("download-dot").addEventListener("click", () => download("infradiagram.dot", lastDot));
document.getElementById("zoom-in").addEventListener("click", () => {
  view.scale = Math.min(2.4, view.scale * 1.15);
  const svg = diagramEl.querySelector("svg");
  if (svg) applyView(svg);
});
document.getElementById("zoom-out").addEventListener("click", () => {
  view.scale = Math.max(0.3, view.scale / 1.15);
  const svg = diagramEl.querySelector("svg");
  if (svg) applyView(svg);
});
document.getElementById("zoom-fit").addEventListener("click", () => {
  const svg = diagramEl.querySelector("svg");
  if (!svg || !lastGraph) return;
  const laid = layoutGraph(lastGraph.nodes || [], lastGraph.edges || []);
  fitView(svg, laid.width, laid.height);
});

bindCanvas();
renderFileList();
loadSamples().catch(() => setStatus("Samples could not be loaded.", true));
