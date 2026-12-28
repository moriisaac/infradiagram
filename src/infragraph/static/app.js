const files = new Map();
const statusEl = document.getElementById("status");
const diagramEl = document.getElementById("diagram");
const warningsEl = document.getElementById("warnings");
const fileListEl = document.getElementById("file-list");
const fileEmptyEl = document.getElementById("file-empty");
const fileCountEl = document.getElementById("file-count");
const mermaidSource = document.getElementById("mermaid-source");
const detailEl = document.getElementById("detail");
const toolbar = document.getElementById("toolbar");
const emptyState = document.getElementById("empty-state");
const exportBtn = document.getElementById("export-btn");
const exportMenu = document.getElementById("export-menu");
const drawBtn = document.getElementById("draw");
const canvasEl = document.getElementById("canvas");
const minimapEl = document.getElementById("minimap");
const sidebar = document.getElementById("sidebar");
const backdrop = document.getElementById("backdrop");

let lastMermaid = "";
let lastDot = "";
let lastGraph = null;
let lastLayout = null;
let view = { x: 0, y: 0, scale: 1 };
let selectedId = null;
let drag = null;
let activeSample = null;
let diagramTitle = "Untitled diagram";

function face(action) {
  const api = window.infradiagramFace;
  if (api && typeof api[action] === "function") api[action]();
}

function faceLookAt(element) {
  const api = window.infradiagramFace;
  if (api && typeof api.lookAt === "function") api.lookAt(element || null);
}

function setStatus(text, isError) {
  statusEl.hidden = false;
  statusEl.textContent = text;
  statusEl.classList.toggle("error", Boolean(isError));
  if (isError) face("fail");
}

function techFor(path, content) {
  const lower = path.toLowerCase();
  if (lower.endsWith(".tf") || lower.endsWith(".tfvars") || lower.endsWith(".hcl")) return "TF";
  if ((content || "").includes("AWSTemplateFormatVersion") || lower.includes("cloudformation")) return "CFN";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml") || lower.endsWith(".json")) {
    if ((content || "").includes("AWSTemplateFormatVersion") || (content || "").includes("Resources:")) return "CFN";
    return "K8S";
  }
  return "TF";
}

function badgeClass(tech) {
  if (tech === "CFN") return "cfn";
  if (tech === "K8S") return "k8s";
  return "tf";
}

function syncControls() {
  fileCountEl.textContent = String(files.size);
  drawBtn.disabled = files.size === 0;
  const ready = Boolean(lastGraph);
  exportBtn.disabled = !ready;
  toolbar.hidden = !ready;
  emptyState.hidden = ready;
  document.getElementById("diagram-title").textContent = diagramTitle;
}

function markSample(id) {
  activeSample = id;
  document.querySelectorAll("#samples .sample").forEach((button) => {
    button.setAttribute("aria-pressed", button.dataset.sample === id ? "true" : "false");
  });
}

function renderFileList() {
  fileListEl.innerHTML = "";
  fileEmptyEl.hidden = files.size > 0;
  for (const [path, content] of files.entries()) {
    const li = document.createElement("li");
    const tech = techFor(path, content);
    const badge = document.createElement("span");
    badge.className = `badge ${badgeClass(tech)}`;
    badge.textContent = tech;
    const name = document.createElement("span");
    name.className = "path";
    name.textContent = path;
    name.title = path;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${path}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      files.delete(path);
      if (activeSample) markSample(null);
      diagramTitle = files.size ? "Custom diagram" : "Untitled diagram";
      renderFileList();
    });
    li.append(badge, name, remove);
    fileListEl.append(li);
  }
  syncControls();
}

function addFile(path, content) {
  const clean = path.replace(/\\/g, "/").split("/").filter((part) => part && part !== "." && part !== "..").join("/");
  if (!clean) return;
  files.set(clean, content);
  renderFileList();
}

async function readChosen(fileList, useRelative) {
  const chosen = Array.from(fileList || []);
  for (const file of chosen) {
    const path = useRelative && file.webkitRelativePath ? file.webkitRelativePath : file.name;
    addFile(path, await file.text());
  }
  if (chosen.length) {
    markSample(null);
    diagramTitle = "Custom diagram";
    syncControls();
    face("listen");
    setStatus(chosen.length === 1 ? "Added 1 file." : `Added ${chosen.length} files.`, false);
  }
}

function readDirectory(entry, prefix) {
  return new Promise((resolve, reject) => {
    const reader = entry.createReader();
    const collected = [];
    const next = () => {
      reader.readEntries(async (batch) => {
        if (!batch.length) {
          try {
            for (const child of collected) await readEntry(child, prefix);
            resolve();
          } catch (err) {
            reject(err);
          }
          return;
        }
        collected.push(...batch);
        next();
      }, reject);
    };
    next();
  });
}

function readEntry(entry, prefix) {
  if (entry.isFile) {
    return new Promise((resolve, reject) => {
      entry.file(async (file) => {
        try {
          addFile(prefix + file.name, await file.text());
          resolve();
        } catch (err) {
          reject(err);
        }
      }, reject);
    });
  }
  if (entry.isDirectory) return readDirectory(entry, `${prefix}${entry.name}/`);
  return Promise.resolve();
}

async function readDrop(dataTransfer) {
  const items = Array.from(dataTransfer.items || []);
  const entries = items.map((item) => item.webkitGetAsEntry && item.webkitGetAsEntry()).filter(Boolean);
  if (entries.length) {
    for (const entry of entries) await readEntry(entry, "");
    markSample(null);
    diagramTitle = "Custom diagram";
    syncControls();
    face("listen");
    setStatus("Files added.", false);
    return;
  }
  await readChosen(dataTransfer.files, false);
}

async function loadSample(id) {
  setStatus("Loading sample…", false);
  face("listen");
  const sampleRes = await fetch(`/api/samples/${id}`);
  if (!sampleRes.ok) {
    setStatus("Could not load that sample.", true);
    return;
  }
  const payload = await sampleRes.json();
  files.clear();
  for (const file of payload.files) addFile(file.path, file.content);
  markSample(id);
  diagramTitle = payload.label || "Sample";
  closeSidebar();
  await draw();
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
    const badge = document.createElement("span");
    badge.className = `badge ${badgeClass(sample.tech)}`;
    badge.textContent = sample.tech;
    button.append(name, badge);
    button.title = sample.detail || sample.label;
    button.addEventListener("click", () => loadSample(sample.id));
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

function updateZoomReadout() {
  document.getElementById("zoom-readout").textContent = `${Math.round(view.scale * 100)}%`;
}

function applyView(svg) {
  const world = svg.querySelector(".world");
  if (world) world.setAttribute("transform", `translate(${view.x} ${view.y}) scale(${view.scale})`);
  updateZoomReadout();
  if (!minimapEl.hidden) paintMinimap();
}

function fitView(svg, width, height) {
  const box = diagramEl.getBoundingClientRect();
  const scale = Math.min((box.width - 48) / width, (box.height - 96) / height, 1.2);
  // Keep labels readable. A wide diagram can be panned instead of shrunk.
  view.scale = Math.max(1, Math.min(1.35, scale || 1));
  view.x = 24;
  view.y = 24;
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
  const selectedEl = selectedId ? svg.querySelector(`.node[data-id="${CSS.escape(selectedId)}"]`) : null;
  faceLookAt(selectedEl);
}

function paintMinimap() {
  if (!lastLayout) return;
  const svg = svgEl("svg", { viewBox: `0 0 ${lastLayout.width} ${lastLayout.height}` });
  for (const item of Object.values(lastLayout.placed)) {
    svg.append(svgEl("rect", {
      x: item.x,
      y: item.y,
      width: item.w,
      height: item.h,
      fill: "#94a3b8",
    }));
  }
  minimapEl.innerHTML = "";
  minimapEl.append(svg);
}

function renderGraph(data) {
  lastGraph = data;
  selectedId = null;
  const nodes = data.nodes || [];
  const edges = data.edges || [];
  lastLayout = layoutGraph(nodes, edges);
  const { placed, width, height } = lastLayout;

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
    world.append(svgEl("path", {
      class: edge.kind === "depends_on" ? "edge depends" : "edge",
      d: `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`,
      "data-from": edge.from,
      "data-to": edge.to,
    }));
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
  fitView(svg, width, height);
  showDetail(null, edges);
  faceLookAt(null);
  syncControls();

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

function resetDiagram() {
  lastGraph = null;
  lastLayout = null;
  diagramEl.hidden = true;
  diagramEl.innerHTML = "";
  warningsEl.hidden = true;
  detailEl.hidden = true;
  minimapEl.hidden = true;
  document.getElementById("map-toggle").setAttribute("aria-pressed", "false");
  mermaidSource.hidden = true;
  syncControls();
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
  detailEl.hidden = true;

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
}

function download(filename, text, type) {
  const blob = new Blob([text], { type: type || "text/plain" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function diagramSvgText() {
  const svg = diagramEl.querySelector("svg");
  if (!svg || !lastLayout) return "";
  const clone = svg.cloneNode(true);
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(lastLayout.width));
  clone.setAttribute("height", String(lastLayout.height));
  const world = clone.querySelector(".world");
  if (world) world.removeAttribute("transform");
  return new XMLSerializer().serializeToString(clone);
}

function exportPng() {
  const text = diagramSvgText();
  if (!text) return;
  const image = new Image();
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  image.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = lastLayout.width * 2;
    canvas.height = lastLayout.height * 2;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--canvas").trim() || "#f8fafc";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const pngUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = pngUrl;
      link.download = "infradiagram.png";
      link.click();
      URL.revokeObjectURL(pngUrl);
    });
    URL.revokeObjectURL(url);
  };
  image.src = url;
}

function closeSidebar() {
  sidebar.classList.remove("open");
  backdrop.hidden = true;
  document.getElementById("menu-btn").setAttribute("aria-expanded", "false");
}

function setTab(which) {
  const upload = which === "upload";
  document.getElementById("tab-upload").setAttribute("aria-selected", upload ? "true" : "false");
  document.getElementById("tab-paste").setAttribute("aria-selected", upload ? "false" : "true");
  document.getElementById("panel-upload").hidden = !upload;
  document.getElementById("panel-paste").hidden = upload;
}

function applyTheme(theme) {
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.getElementById("theme-toggle").setAttribute("aria-label", theme === "dark" ? "Switch to light theme" : "Switch to dark theme");
  localStorage.setItem("infradiagram-theme", theme);
}

document.getElementById("browse-files").addEventListener("click", () => document.getElementById("file-input").click());
document.getElementById("browse-folder").addEventListener("click", () => document.getElementById("folder-input").click());
document.getElementById("file-input").addEventListener("change", (event) => {
  readChosen(event.target.files, false);
  event.target.value = "";
});
document.getElementById("folder-input").addEventListener("change", (event) => {
  readChosen(event.target.files, true);
  event.target.value = "";
});

const dropzone = document.getElementById("dropzone");
["dragenter", "dragover"].forEach((name) => {
  dropzone.addEventListener(name, (event) => {
    event.preventDefault();
    dropzone.classList.add("over");
  });
});
["dragleave", "drop"].forEach((name) => {
  dropzone.addEventListener(name, (event) => {
    event.preventDefault();
    dropzone.classList.remove("over");
  });
});
dropzone.addEventListener("drop", (event) => readDrop(event.dataTransfer));

document.getElementById("tab-upload").addEventListener("click", () => setTab("upload"));
document.getElementById("tab-paste").addEventListener("click", () => setTab("paste"));
document.getElementById("add-paste").addEventListener("click", () => {
  const name = document.getElementById("paste-name").value.trim() || "main.tf";
  const content = document.getElementById("paste").value;
  if (!content.trim()) {
    setStatus("Paste some infrastructure code first.", true);
    return;
  }
  addFile(name, content);
  markSample(null);
  diagramTitle = "Custom diagram";
  syncControls();
  face("listen");
  setStatus("Snippet added. Draw the diagram when the list looks right.", false);
});

document.getElementById("draw").addEventListener("click", draw);
document.getElementById("clear").addEventListener("click", () => {
  files.clear();
  markSample(null);
  diagramTitle = "Untitled diagram";
  renderFileList();
  resetDiagram();
  statusEl.hidden = true;
  face("idle");
});
document.getElementById("group-by").addEventListener("change", () => {
  if (files.size) draw();
});

document.querySelectorAll("[data-sample]").forEach((button) => {
  button.addEventListener("click", () => loadSample(button.dataset.sample));
});

exportBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  const open = exportMenu.hidden;
  exportMenu.hidden = !open;
  exportBtn.setAttribute("aria-expanded", open ? "true" : "false");
});
document.addEventListener("click", () => {
  exportMenu.hidden = true;
  exportBtn.setAttribute("aria-expanded", "false");
});
exportMenu.addEventListener("click", (event) => {
  const kind = event.target.dataset.export;
  if (!kind || !lastGraph) return;
  if (kind === "svg") download("infradiagram.svg", diagramSvgText(), "image/svg+xml");
  if (kind === "png") exportPng();
  if (kind === "json") download("infradiagram.json", JSON.stringify(lastGraph, null, 2), "application/json");
  if (kind === "mermaid") download("infradiagram.mmd", lastMermaid);
  if (kind === "dot") download("infradiagram.dot", lastDot);
});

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
  if (!svg || !lastLayout) return;
  fitView(svg, lastLayout.width, lastLayout.height);
});
document.getElementById("relayout").addEventListener("click", () => {
  if (lastGraph) renderGraph(lastGraph);
});
document.getElementById("grid-toggle").addEventListener("click", (event) => {
  const on = canvasEl.classList.toggle("no-grid") === false;
  event.currentTarget.setAttribute("aria-pressed", on ? "true" : "false");
});
document.getElementById("map-toggle").addEventListener("click", (event) => {
  minimapEl.hidden = !minimapEl.hidden;
  event.currentTarget.setAttribute("aria-pressed", minimapEl.hidden ? "false" : "true");
  if (!minimapEl.hidden) paintMinimap();
});

document.getElementById("theme-toggle").addEventListener("click", () => {
  applyTheme(document.documentElement.classList.contains("dark") ? "light" : "dark");
});
document.getElementById("docs-btn").addEventListener("click", () => document.getElementById("docs").showModal());
document.getElementById("menu-btn").addEventListener("click", () => {
  const open = !sidebar.classList.contains("open");
  sidebar.classList.toggle("open", open);
  backdrop.hidden = !open;
  document.getElementById("menu-btn").setAttribute("aria-expanded", open ? "true" : "false");
});
backdrop.addEventListener("click", closeSidebar);

applyTheme(localStorage.getItem("infradiagram-theme") === "dark" ? "dark" : "light");
bindCanvas();
renderFileList();
syncControls();
loadSamples().catch(() => setStatus("Samples could not be loaded.", true));
