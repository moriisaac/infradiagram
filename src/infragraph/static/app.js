const files = new Map();
const statusEl = document.getElementById("status");
const diagramEl = document.getElementById("diagram");
const warningsEl = document.getElementById("warnings");
const fileListEl = document.getElementById("file-list");
const fileEmptyEl = document.getElementById("file-empty");
const fileCountEl = document.getElementById("file-count");
const mermaidSource = document.getElementById("mermaid-source");
const detailEl = document.getElementById("detail");
const emptyState = document.getElementById("empty-state");
const exportBtn = document.getElementById("export-btn");
const exportMenu = document.getElementById("export-menu");
const drawBtn = document.getElementById("draw");
const canvasEl = document.getElementById("canvas");
const sidebar = document.getElementById("sidebar");
const backdrop = document.getElementById("backdrop");

let lastMermaid = "";
let lastDot = "";
let lastGraph = null;
let sourceGraph = null;
let lastLayout = null;
let view = { x: 0, y: 0, scale: 1 };
let selectedId = null;
let drag = null;
let activeSample = null;
let diagramTitle = "Untitled diagram";
let ignoredPaths = [];
let scannedCount = 0;
let sawGit = false;
let showIgnored = false;
let fileQuery = "";
let fileFilter = "all";
let visibleRows = [];
let graphMode = "auto";
let openCluster = null;
let pendingGraph = null;
let compactLayout = false;
let statusTimer = null;
let drawnFiles = new Map();
const sampleTech = {};
const TECH_COLORS = { TF: "#7B42BC", CFN: "#E2761B", K8S: "#326CE5" };
const CLOSE_ICON = '<svg class="icon sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 18L18 6M6 6l12 12"/></svg>';

const SKIP_DIRS = new Set([".git", ".github", ".terraform", ".venv", "venv", "node_modules", "vendor", "__pycache__", "dist", "build", ".idea", ".vscode"]);
const SKIP_NAMES = new Set([".ds_store", "thumbs.db", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "poetry.lock", "cargo.lock", "composer.lock"]);
const SKIP_SUFFIXES = [".lock", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".zip", ".gz", ".tgz", ".tar", ".bz2", ".7z", ".rar", ".woff", ".woff2", ".ttf", ".pdf", ".wasm", ".jar", ".exe", ".bin", ".pyc"];
const KEEP_SUFFIXES = [".tf", ".yaml", ".yml", ".json", ".template"];
const ROW_HEIGHT = 36;

function face(action) {
  const api = window.infradiagramFace;
  if (api && typeof api[action] === "function") api[action]();
}

function faceLookAt(element) {
  const api = window.infradiagramFace;
  if (api && typeof api.lookAt === "function") api.lookAt(element || null);
}

function setStatus(text, isError, busy) {
  clearTimeout(statusTimer);
  statusEl.hidden = false;
  document.getElementById("status-text").textContent = text;
  statusEl.classList.toggle("error", Boolean(isError));
  statusEl.classList.toggle("busy", Boolean(busy));
  if (isError) face("fail");
  if (!busy) statusTimer = setTimeout(hideStatus, isError ? 5000 : 2400);
}

function hideStatus() {
  clearTimeout(statusTimer);
  statusEl.hidden = true;
}

function techFor(path, content) {
  const lower = path.toLowerCase();
  if (lower.endsWith(".tf") || lower.endsWith(".tf.json")) return "TF";
  if (lower.endsWith(".template")) return "CFN";
  if ((content || "").includes("AWSTemplateFormatVersion") || lower.includes("cloudformation")) return "CFN";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml") || lower.endsWith(".json")) {
    if (/"?Resources"?\s*:/.test(content || "") && (content || "").includes("AWS::")) return "CFN";
  }
  return "K8S";
}

function badgeClass(tech) {
  if (tech === "CFN") return "cfn";
  if (tech === "K8S") return "k8s";
  return "tf";
}

function formatCount(count) {
  if (count < 1000) return String(count);
  return `${(count / 1000).toFixed(count < 10000 ? 1 : 0)}k`;
}

function noun(count, word) {
  return `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;
}

function syncControls() {
  fileCountEl.textContent = formatCount(files.size);
  drawBtn.disabled = files.size === 0;
  emptyState.hidden = Boolean(lastGraph) || Boolean(pendingGraph);
  const custom = !activeSample && files.size > 0;
  const title = custom ? `Custom (${formatCount(files.size)} file${files.size === 1 ? "" : "s"})` : diagramTitle;
  document.getElementById("diagram-title").textContent = title;
  const dot = document.getElementById("diagram-dot");
  dot.style.backgroundColor = activeSample ? TECH_COLORS[sampleTech[activeSample]] || "" : custom ? "#10B981" : "";
  document.getElementById("change-source").hidden = files.size === 0 && ignoredPaths.length === 0;
}

function markSample(id) {
  activeSample = id;
  document.querySelectorAll("#samples .sample").forEach((button) => {
    button.setAttribute("aria-pressed", button.dataset.sample === id ? "true" : "false");
  });
}

function cleanPath(path) {
  return path.replace(/\\/g, "/").split("/").filter((part) => part && part !== "." && part !== "..").join("/");
}

function skipReason(path) {
  const clean = cleanPath(path);
  if (!clean) return "empty path";
  const parts = clean.split("/");
  const name = parts[parts.length - 1];
  const lower = name.toLowerCase();
  if (parts.some((part) => SKIP_DIRS.has(part))) return parts.includes(".git") ? "git metadata" : "ignored directory";
  if (SKIP_NAMES.has(lower) || lower.endsWith(".lock")) return "ignored file";
  if (SKIP_SUFFIXES.some((suffix) => lower.endsWith(suffix))) return "binary or archive";
  if (name === "Kustomization" || lower === "kustomization.yaml" || lower === "kustomization.yml" || lower.endsWith(".tf.json")) return null;
  if (KEEP_SUFFIXES.some((suffix) => lower.endsWith(suffix))) return null;
  return "not an infrastructure file";
}

function middlePath(path) {
  if (path.length <= 32) return path;
  return `${path.slice(0, 12)}…${path.slice(-16)}`;
}

function shortFolder(path) {
  const parts = path.split("/");
  parts.pop();
  const folder = parts.join("/");
  if (!folder) return "";
  if (folder.length <= 28) return folder;
  return `${folder.slice(0, 12)}…/${parts[parts.length - 1]}`;
}

function rowsForView() {
  if (showIgnored) {
    return ignoredPaths
      .filter((path) => path.toLowerCase().includes(fileQuery))
      .map((path) => ({ path, ignored: true }));
  }
  return Array.from(files.entries())
    .filter(([path, content]) => {
      if (fileQuery && !path.toLowerCase().includes(fileQuery)) return false;
      if (fileFilter === "all") return true;
      return badgeClass(techFor(path, content)) === fileFilter;
    })
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, content]) => ({ path, content, ignored: false }));
}

function paintFileWindow() {
  const windowEl = fileListEl.querySelector(".file-window");
  if (!windowEl) return;
  const start = Math.max(0, Math.floor(fileListEl.scrollTop / ROW_HEIGHT) - 4);
  const visible = Math.ceil((fileListEl.clientHeight || 280) / ROW_HEIGHT) + 8;
  const slice = visibleRows.slice(start, start + visible);
  windowEl.innerHTML = "";
  windowEl.style.height = `${visibleRows.length * ROW_HEIGHT}px`;
  slice.forEach((row, offset) => {
    const item = document.createElement("div");
    item.className = "file-row";
    item.title = row.path;
    item.style.top = `${(start + offset) * ROW_HEIGHT}px`;
    const copy = document.createElement("span");
    copy.className = "file-copy";
    const name = document.createElement("span");
    name.className = "path";
    name.textContent = row.ignored ? middlePath(row.path) : row.path.split("/").pop();
    name.title = row.path;
    const folder = document.createElement("span");
    folder.className = "folder";
    const folderText = row.ignored ? "" : shortFolder(row.path);
    folder.textContent = folderText;
    folder.hidden = !folderText;
    copy.append(name, folder);
    if (row.ignored) {
      item.append(copy);
    } else {
      const badge = document.createElement("span");
      badge.className = `badge ${badgeClass(techFor(row.path, row.content))}`;
      badge.textContent = techFor(row.path, row.content);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.setAttribute("aria-label", `Remove ${row.path}`);
      remove.innerHTML = CLOSE_ICON;
      remove.addEventListener("click", () => {
        files.delete(row.path);
        if (activeSample) markSample(null);
        diagramTitle = files.size ? "Custom diagram" : "Untitled diagram";
        if (!files.size) resetDiagram();
        renderFileList();
      });
      item.append(badge, copy, remove);
    }
    windowEl.append(item);
  });
}

function renderFileList() {
  const hasAnything = files.size > 0 || ignoredPaths.length > 0;
  fileEmptyEl.hidden = hasAnything;
  const summary = document.getElementById("scan-summary");
  const tools = document.getElementById("file-tools");
  const gitNotice = document.getElementById("git-notice");
  const ignoredToggle = document.getElementById("toggle-ignored");
  document.getElementById("scan-box").hidden = ignoredPaths.length === 0;
  if (scannedCount) {
    summary.textContent = `${noun(Math.max(scannedCount, files.size + ignoredPaths.length), "file")} scanned → ${noun(files.size, "infrastructure file")} (${ignoredPaths.length.toLocaleString()} ignored)`;
  }
  gitNotice.hidden = !sawGit;
  tools.hidden = files.size < 6 && !fileQuery && fileFilter === "all";
  ignoredToggle.hidden = ignoredPaths.length === 0;
  ignoredToggle.textContent = showIgnored ? "Show infrastructure files" : "View skipped";
  visibleRows = rowsForView();
  fileListEl.hidden = visibleRows.length === 0;
  fileListEl.innerHTML = `<div class="file-window"></div>`;
  fileListEl.scrollTop = 0;
  paintFileWindow();
  syncControls();
}

function noteScan(path, ignored) {
  scannedCount += 1;
  if (path.split("/").includes(".git")) sawGit = true;
  if (ignored) ignoredPaths.push(cleanPath(path));
}

function addFile(path, content) {
  const clean = cleanPath(path);
  if (!clean) return;
  files.set(clean, content);
}

function startCustom() {
  if (activeSample) {
    files.clear();
    resetScan();
    resetFileFilters();
    markSample(null);
  }
  showIgnored = false;
}

function reportAdded() {
  if (!files.size) {
    setStatus("No infrastructure files found. Use .tf, .yaml, .yml, or .json files.", true);
    return;
  }
  const skipped = ignoredPaths.length ? ` · ${ignoredPaths.length.toLocaleString()} skipped` : "";
  setStatus(`${noun(files.size, "infrastructure file")} ready${skipped}`, false);
}

function resetFileFilters() {
  fileQuery = "";
  fileFilter = "all";
  document.getElementById("file-search").value = "";
  document.querySelectorAll("[data-filter]").forEach((item) => {
    item.setAttribute("aria-pressed", item.dataset.filter === "all" ? "true" : "false");
  });
}

function resetScan() {
  ignoredPaths = [];
  scannedCount = 0;
  sawGit = false;
  showIgnored = false;
}

async function readChosen(fileList, useRelative) {
  const chosen = Array.from(fileList || []);
  if (!chosen.length) return;
  startCustom();
  for (const file of chosen) {
    const path = useRelative && file.webkitRelativePath ? file.webkitRelativePath : file.name;
    const reason = skipReason(path);
    noteScan(path, Boolean(reason));
    if (reason) continue;
    const content = await file.text();
    if (content.includes("\0")) {
      ignoredPaths.push(cleanPath(path));
      continue;
    }
    addFile(path, content);
  }
  if (chosen.length) {
    markSample(null);
    diagramTitle = "Custom diagram";
    renderFileList();
    face("listen");
    reportAdded();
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
          const path = prefix + file.name;
          const reason = skipReason(path);
          noteScan(path, Boolean(reason));
          if (!reason) {
            const content = await file.text();
            if (content.includes("\0")) ignoredPaths.push(cleanPath(path));
            else addFile(path, content);
          }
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
    startCustom();
    for (const entry of entries) await readEntry(entry, "");
    markSample(null);
    diagramTitle = "Custom diagram";
    renderFileList();
    face("listen");
    reportAdded();
    return;
  }
  await readChosen(dataTransfer.files, false);
}

async function loadSample(id) {
  setStatus("Loading sample…", false, true);
  face("listen");
  const sampleRes = await fetch(`/api/samples/${id}`).catch(() => null);
  if (!sampleRes || !sampleRes.ok) {
    setStatus("Could not load that sample.", true);
    return;
  }
  const payload = await sampleRes.json();
  files.clear();
  resetScan();
  resetFileFilters();
  graphMode = "auto";
  for (const file of payload.files) {
    noteScan(file.path, false);
    addFile(file.path, file.content);
  }
  markSample(id);
  diagramTitle = payload.label || "Sample";
  renderFileList();
  closeSidebar();
  await draw(`Loaded "${payload.label || "sample"}"`);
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
    const detail = document.createElement("span");
    detail.className = "sample-detail";
    detail.textContent = sample.detail || "";
    const head = document.createElement("span");
    head.className = "sample-head";
    head.append(name, badge);
    button.append(head, detail);
    sampleTech[sample.id] = sample.tech;
    button.title = sample.detail || sample.label;
    button.addEventListener("click", () => loadSample(sample.id));
    box.append(button);
  }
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

function zoomBy(next, cx, cy) {
  const box = canvasEl.getBoundingClientRect();
  const px = cx ?? box.width / 2;
  const py = cy ?? box.height / 2;
  const scale = Math.min(2.4, Math.max(0.3, next));
  view.x = px - ((px - view.x) / view.scale) * scale;
  view.y = py - ((py - view.y) / view.scale) * scale;
  view.scale = scale;
  const svg = diagramEl.querySelector("svg");
  if (svg) applyView(svg);
  else updateZoomReadout();
}

function applyView(svg) {
  const world = svg.querySelector(".world");
  if (world) world.setAttribute("transform", `translate(${view.x} ${view.y}) scale(${view.scale})`);
  diagramEl.classList.toggle("lod-low", view.scale < 0.72 && Boolean(lastGraph && (lastGraph.nodes || []).length > 40));
  cullViewport(svg);
  updateZoomReadout();
}

function cullViewport(svg) {
  if (!svg || !lastLayout || (lastGraph.nodes || []).length < 120) return;
  const box = diagramEl.getBoundingClientRect();
  const pad = 80;
  svg.querySelectorAll(".node, .edge").forEach((el) => {
    const isNode = el.classList.contains("node");
    const from = lastLayout.placed[el.getAttribute(isNode ? "data-id" : "data-from")];
    const to = isNode ? from : lastLayout.placed[el.getAttribute("data-to")];
    if (!from || !to) return;
    const left = view.x + Math.min(from.x, to.x) * view.scale;
    const right = view.x + Math.max(from.x + from.w, to.x + to.w) * view.scale;
    const top = view.y + Math.min(from.y, to.y) * view.scale;
    const bottom = view.y + Math.max(from.y + from.h, to.y + to.h) * view.scale;
    const hidden = right < -pad || bottom < -pad || left > box.width + pad || top > box.height + pad;
    el.style.display = hidden ? "none" : "";
  });
}

function fitView(svg, width, height) {
  const box = diagramEl.getBoundingClientRect();
  const usableH = box.height - 96;
  const scale = Math.min((box.width - 64) / width, (usableH - 48) / height, 1);
  // Keep labels readable on small screens. A wide diagram can be panned.
  const floor = box.width < 640 ? 0.8 : 0.6;
  view.scale = Math.max(floor, scale || 1);
  const w = width * view.scale;
  const h = height * view.scale;
  view.x = w < box.width - 48 ? (box.width - w) / 2 : 24;
  view.y = h < usableH - 24 ? (usableH - h) / 2 + 8 : 24;
  applyView(svg);
}

function nodeTech(node) {
  if (node.tech) return node.tech;
  if (node.provider === "kubernetes") return "K8S";
  if ((node.type || "").includes("::")) return "CFN";
  const source = node.source || "";
  return techFor(source, drawnFiles.get(source));
}

function clip(text, max) {
  const value = String(text || "");
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function definitionFor(node) {
  const text = drawnFiles.get(node.source) || "";
  if (!text) return "";
  const tech = nodeTech(node);
  if (tech === "TF") {
    const name = `"${escapeRegex(node.name)}"`;
    const head = node.type === "module"
      ? `module\\s+${name}`
      : node.type.startsWith("data.")
        ? `data\\s+"${escapeRegex(node.type.slice(5))}"\\s+${name}`
        : `resource\\s+"${escapeRegex(node.type)}"\\s+${name}`;
    const pattern = new RegExp(`${head}\\s*\\{`);
    const match = pattern.exec(text);
    if (match) {
      let depth = 0;
      for (let i = match.index + match[0].length - 1; i < text.length; i += 1) {
        if (text[i] === "{") depth += 1;
        if (text[i] === "}") depth -= 1;
        if (depth === 0) return text.slice(match.index, i + 1);
      }
    }
  }
  if (tech === "CFN") {
    const lines = text.split("\n");
    const start = lines.findIndex((line) => new RegExp(`^\\s*"?${escapeRegex(node.name)}"?\\s*:`).test(line));
    if (start >= 0) {
      const indent = lines[start].search(/\S/);
      let end = start + 1;
      while (end < lines.length && (!lines[end].trim() || lines[end].search(/\S/) > indent)) end += 1;
      return lines.slice(start, end).map((line) => line.slice(indent)).join("\n").trim();
    }
  }
  if (tech === "K8S") {
    const docs = text.split(/^---\s*$/m);
    const kind = new RegExp(`^kind:\\s*["']?${escapeRegex(node.type)}["']?\\s*$`, "m");
    const same = docs.filter((item) => kind.test(item));
    const doc = same.find((item) => item.includes(node.name)) || same[0];
    if (doc) return doc.trim();
  }
  return text.trim().slice(0, 4000);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function detailField(key, value) {
  const field = el("div");
  const val = el("span", "detail-val", value);
  val.title = value;
  field.append(el("span", "detail-key", key), val);
  return field;
}

function detailLinks(key, ids) {
  const field = el("div");
  field.append(el("span", "detail-key", key));
  const links = el("div", "detail-links");
  for (const id of new Set(ids)) {
    const target = (lastGraph.nodes || []).find((item) => item.id === id);
    const button = el("button", "", target ? target.name : id);
    if (target) button.title = target.label;
    button.type = "button";
    button.addEventListener("click", () => {
      selectedId = id;
      paintSelection(diagramEl.querySelector("svg"));
    });
    links.append(button);
  }
  field.append(links);
  return field;
}

function showDetail(node, edges) {
  canvasEl.classList.toggle("inspecting", Boolean(node));
  detailEl.innerHTML = "";
  detailEl.hidden = !node;
  if (!node) return;
  const head = el("div", "detail-head");
  const title = el("div", "detail-title");
  const name = el("strong", "", node.name);
  name.title = node.label;
  title.append(el("span", `swatch ${badgeClass(nodeTech(node))}`), name);
  const close = el("button");
  close.type = "button";
  close.setAttribute("aria-label", "Close inspector");
  close.innerHTML = CLOSE_ICON;
  close.addEventListener("click", () => {
    selectedId = null;
    paintSelection(diagramEl.querySelector("svg"));
  });
  head.append(title, close);

  const body = el("div", "detail-body");
  const grid = el("div", "detail-grid");
  grid.append(detailField("Type", node.type), detailField("Scope", node.scope || "default"));
  body.append(grid);
  const tags = Object.entries(node.tags || {});
  if (tags.length) body.append(detailField("Tags", tags.map(([key, value]) => `${key}=${value}`).join("  ")));
  const outgoing = edges.filter((edge) => edge.from === node.id).map((edge) => edge.to);
  const incoming = edges.filter((edge) => edge.to === node.id).map((edge) => edge.from);
  if (outgoing.length) body.append(detailLinks("Uses", outgoing));
  if (incoming.length) body.append(detailLinks("Used by", incoming));
  const code = definitionFor(node);
  if (code) {
    const field = el("div");
    const key = el("span", "detail-key", "Definition");
    field.append(key, el("pre", "", code));
    body.append(field);
  }
  body.append(detailField("Source", node.source));
  detailEl.append(head, body);
}

function paintSelection(svg) {
  if (!lastGraph || !svg) return;
  const near = selectedId ? neighbors(selectedId, lastGraph.edges || []) : null;
  svg.querySelectorAll(".node").forEach((nodeEl) => {
    const id = nodeEl.getAttribute("data-id");
    nodeEl.classList.toggle("selected", id === selectedId);
    nodeEl.classList.toggle("dim", Boolean(near) && !near.has(id));
  });
  svg.querySelectorAll(".edge").forEach((edgeEl) => {
    const linked = edgeEl.getAttribute("data-from") === selectedId || edgeEl.getAttribute("data-to") === selectedId;
    edgeEl.classList.toggle("active", Boolean(selectedId) && linked);
    edgeEl.classList.toggle("dim", Boolean(selectedId) && !linked);
  });
  const node = (lastGraph.nodes || []).find((item) => item.id === selectedId) || null;
  showDetail(node && node.type !== "cluster" ? node : null, lastGraph.edges || []);
  const selectedEl = selectedId ? svg.querySelector(`.node[data-id="${CSS.escape(selectedId)}"]`) : null;
  if (selectedEl && !detailEl.hidden) keepVisible(svg, selectedEl);
  faceLookAt(selectedEl);
}

function keepVisible(svg, nodeEl) {
  const canvas = canvasEl.getBoundingClientRect();
  const panel = detailEl.getBoundingClientRect();
  const card = nodeEl.getBoundingClientRect();
  const margin = 16;
  const bottomSheet = panel.top > canvas.top + 40;
  const right = bottomSheet ? canvas.right - margin : panel.left - margin;
  const bottom = bottomSheet ? panel.top - margin : canvas.bottom - 80;
  const left = canvas.left + margin;
  const top = canvas.top + margin;
  let dx = 0;
  let dy = 0;
  if (card.right > right) dx = right - card.right;
  if (card.left + dx < left) dx = left - card.left;
  if (card.bottom > bottom) dy = bottom - card.bottom;
  if (card.top + dy < top) dy = top - card.top;
  if (!dx && !dy) return;
  view.x += dx;
  view.y += dy;
  applyView(svg);
}

function clusterKey(node) {
  const source = node.source || "";
  const parts = source.split("/").filter(Boolean);
  if (parts.length > 1) return parts[0];
  return node.group || "project";
}

function clusteredGraph(data) {
  const groups = {};
  for (const node of data.nodes || []) {
    const key = clusterKey(node);
    (groups[key] ||= []).push(node);
  }
  const nodes = Object.entries(groups).map(([key, members]) => ({
    id: `cluster:${key}`,
    label: `${key} · ${members.length}`,
    type: "cluster",
    name: key,
    source: key,
    category: "Cluster",
    count: members.length,
    tech: nodeTech(members[0]),
    cluster: key,
  }));
  const edges = [];
  const seen = new Set();
  const owner = Object.fromEntries((data.nodes || []).map((node) => [node.id, clusterKey(node)]));
  for (const edge of data.edges || []) {
    const from = owner[edge.from];
    const to = owner[edge.to];
    if (!from || !to || from === to) continue;
    const id = `${from}->${to}`;
    if (seen.has(id)) continue;
    seen.add(id);
    edges.push({ from: `cluster:${from}`, to: `cluster:${to}`, kind: "reference" });
  }
  return { nodes, edges, clustered: true };
}

function graphForCluster(data, key) {
  const nodes = (data.nodes || []).filter((node) => clusterKey(node) === key);
  const ids = new Set(nodes.map((node) => node.id));
  const edges = (data.edges || []).filter((edge) => ids.has(edge.from) && ids.has(edge.to));
  return { nodes, edges };
}

function layoutInWorker(nodes, edges) {
  const compact = compactLayout;
  if (nodes.length < 180 || typeof Worker === "undefined") return Promise.resolve(layoutGraph(nodes, edges, compact));
  return new Promise((resolve) => {
    const worker = new Worker("/static/layout.js");
    worker.onmessage = (event) => {
      worker.terminate();
      resolve(event.data);
    };
    worker.onerror = () => {
      worker.terminate();
      resolve(layoutGraph(nodes, edges, compact));
    };
    worker.postMessage({ nodes, edges, compact });
  });
}

function svgText(className, x, y, text, attrs) {
  const node = svgEl("text", { class: className, x, y, ...attrs });
  node.textContent = text;
  return node;
}

function edgePath(from, to) {
  const gap = 4;
  if (to.x >= from.x + from.w) {
    const x1 = from.x + from.w + 2;
    const y1 = from.y + from.h / 2;
    const x2 = to.x - gap;
    const y2 = to.y + to.h / 2;
    const mid = (x1 + x2) / 2;
    return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
  }
  if (to.x + to.w <= from.x) {
    const x1 = from.x - 2;
    const y1 = from.y + from.h / 2;
    const x2 = to.x + to.w + gap;
    const y2 = to.y + to.h / 2;
    const mid = (x1 + x2) / 2;
    return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
  }
  const down = to.y > from.y;
  const x1 = from.x + from.w / 2;
  const y1 = down ? from.y + from.h + 2 : from.y - 2;
  const x2 = to.x + to.w / 2;
  const y2 = down ? to.y - gap : to.y + to.h + gap;
  const mid = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`;
}

function renderNode(item) {
  const { node, x, y, w, h } = item;
  const tech = nodeTech(node);
  const tone = badgeClass(tech);
  const group = svgEl("g", { class: "node", "data-id": node.id, tabindex: "0", role: "button", "aria-label": node.label });
  const tip = svgEl("title");
  tip.textContent = node.label;
  const pillW = tech.length * 6 + 12;
  group.append(
    tip,
    svgEl("rect", { class: "card", x, y, width: w, height: h, rx: 12 }),
    svgEl("rect", { class: `pill ${tone}`, x: x + 12, y: y + 12, width: pillW, height: 17, rx: 4 }),
    svgText(`pill-text ${tone}`, x + 12 + pillW / 2, y + 24, tech, { "text-anchor": "middle" }),
    svgText("node-kind", x + w - 12, y + 24, clip(node.category || "Other", 16), { "text-anchor": "end" }),
    svgText("node-name", x + 12, y + 49, clip(node.name || node.label, 22)),
    svgText("node-type", x + 12, y + 67, clip(node.cluster ? noun(node.count, "resource") : node.type, 24)),
  );
  return group;
}

let renderToken = 0;

async function renderGraph(data) {
  const token = ++renderToken;
  lastGraph = data;
  selectedId = null;
  const nodes = data.nodes || [];
  const edges = data.edges || [];
  const layout = await layoutInWorker(nodes, edges);
  if (token !== renderToken) return;
  lastLayout = layout;
  const { placed, groups, width, height } = layout;

  const svg = svgEl("svg", { role: "group", "aria-label": "Infrastructure diagram" });
  const defs = svgEl("defs");
  const marker = svgEl("marker", { id: "arrow", viewBox: "0 0 10 12", refX: 8, refY: 6, markerWidth: 10, markerHeight: 12, markerUnits: "userSpaceOnUse", orient: "auto" });
  marker.append(svgEl("path", { class: "arrow", d: "M3 1l5 5-5 5" }));
  defs.append(marker);
  svg.append(defs);
  const world = svgEl("g", { class: "world" });

  for (const box of groups) {
    const group = svgEl("g", { class: "group" });
    const label = clip(box.name.toUpperCase(), 40);
    const tagW = label.length * 6.5 + 16;
    group.append(
      svgEl("rect", { class: "box", x: box.x, y: box.y, width: box.w, height: box.h, rx: 12 }),
      svgEl("rect", { class: "tag", x: box.x + 12, y: box.y - 10, width: tagW, height: 20, rx: 4 }),
      svgText("", box.x + 20, box.y + 3.5, label),
    );
    world.append(group);
  }

  const seen = new Set();
  for (const edge of edges) {
    const from = placed[edge.from];
    const to = placed[edge.to];
    const key = `${edge.from}->${edge.to}`;
    if (!from || !to || seen.has(key)) continue;
    seen.add(key);
    world.append(svgEl("path", {
      class: edge.kind === "depends_on" ? "edge depends" : "edge",
      d: edgePath(from, to),
      "marker-end": "url(#arrow)",
      "data-from": edge.from,
      "data-to": edge.to,
    }));
  }

  for (const item of Object.values(placed)) {
    const group = renderNode(item);
    const activate = () => {
      if (item.node.cluster && data.clustered) {
        openCluster = item.node.cluster;
        document.getElementById("cluster-back").hidden = false;
        renderGraph(graphForCluster(sourceGraph || lastGraph, openCluster));
        return;
      }
      selectedId = selectedId === item.node.id ? null : item.node.id;
      paintSelection(svg);
    };
    group.addEventListener("click", (event) => {
      event.stopPropagation();
      activate();
    });
    group.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      activate();
    });
    world.append(group);
  }

  svg.append(world);
  diagramEl.innerHTML = "";
  diagramEl.classList.toggle("large", nodes.length > 120);
  diagramEl.append(svg);
  diagramEl.hidden = false;
  fitView(svg, width, height);
  showDetail(null, edges);
  faceLookAt(null);
  syncControls();
}

function bindCanvas() {
  diagramEl.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".node")) return;
    drag = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, moved: false };
    diagramEl.classList.add("dragging");
    diagramEl.setPointerCapture(event.pointerId);
  });
  diagramEl.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    view.x = drag.vx + dx;
    view.y = drag.vy + dy;
    const svg = diagramEl.querySelector("svg");
    if (svg) applyView(svg);
  });
  const endDrag = () => {
    if (drag && !drag.moved && selectedId) {
      selectedId = null;
      paintSelection(diagramEl.querySelector("svg"));
    }
    drag = null;
    diagramEl.classList.remove("dragging");
  };
  diagramEl.addEventListener("pointerup", endDrag);
  diagramEl.addEventListener("pointercancel", endDrag);
  diagramEl.addEventListener("wheel", (event) => {
    event.preventDefault();
    const box = diagramEl.getBoundingClientRect();
    zoomBy(view.scale * (event.deltaY < 0 ? 1.08 : 0.92), event.clientX - box.left, event.clientY - box.top);
  }, { passive: false });
}

let drawToken = 0;

function resetDiagram() {
  drawToken += 1;
  renderToken += 1;
  lastGraph = null;
  sourceGraph = null;
  lastLayout = null;
  pendingGraph = null;
  openCluster = null;
  selectedId = null;
  graphMode = "auto";
  view = { x: 0, y: 0, scale: 1 };
  updateZoomReadout();
  document.getElementById("scale-choice").hidden = true;
  document.getElementById("cluster-back").hidden = true;
  diagramEl.hidden = true;
  diagramEl.innerHTML = "";
  warningsEl.hidden = true;
  showDetail(null, []);
  mermaidSource.hidden = true;
  syncControls();
}

async function draw(message) {
  if (files.size === 0) {
    setStatus("Add a file or load a sample first.", true);
    return;
  }
  const token = ++drawToken;
  setStatus("Reading files…", false, true);
  face("work");
  warningsEl.hidden = true;
  mermaidSource.hidden = true;
  pendingGraph = null;
  openCluster = null;
  document.getElementById("scale-choice").hidden = true;
  document.getElementById("cluster-back").hidden = true;
  showDetail(null, []);

  const snapshot = new Map(files);
  const body = {
    files: Array.from(snapshot.entries()).map(([path, content]) => ({ path, content })),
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
    if (token === drawToken) setStatus("The diagram service did not respond.", true);
    return;
  }

  const data = await res.json().catch(() => ({}));
  if (token !== drawToken) return;
  if (!res.ok) {
    const detail = data.detail || "Could not draw that input.";
    setStatus(typeof detail === "string" ? detail : "Could not draw that input.", true);
    syncControls();
    return;
  }

  drawnFiles = snapshot;
  lastMermaid = data.mermaid || "";
  lastDot = data.dot || "";
  mermaidSource.textContent = lastMermaid;

  try {
    const count = (data.nodes || []).length;
    if (count > 1000 && graphMode === "auto") {
      resetDiagram();
      pendingGraph = data;
      document.getElementById("scale-copy").textContent = `${count.toLocaleString()} resources. Choose a view before drawing.`;
      document.getElementById("scale-choice").hidden = false;
      emptyState.hidden = true;
      hideStatus();
      face("listen");
    } else {
      sourceGraph = data;
      const viewData = count > 250 && graphMode !== "full" ? clusteredGraph(data) : data;
      await renderGraph(viewData);
      if (token !== drawToken) return;
      setStatus(message || (activeSample ? "Diagram updated" : "Diagram generated"), false);
      face("ok");
    }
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

const EXPORT_PAD = 32;
const EXPORT_PROPS = ["fill", "stroke", "stroke-width", "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "font-family", "font-size", "font-weight", "letter-spacing"];

function diagramSvgText() {
  const svg = diagramEl.querySelector("svg");
  if (!svg || !lastLayout) return "";
  const marked = Array.from(svg.querySelectorAll(".selected, .active, .dim"));
  const classes = marked.map((item) => item.getAttribute("class"));
  marked.forEach((item) => item.classList.remove("selected", "active", "dim"));
  const clone = svg.cloneNode(true);
  const source = svg.querySelectorAll("rect, path, text");
  clone.querySelectorAll("rect, path, text").forEach((copy, index) => {
    const style = getComputedStyle(source[index]);
    for (const prop of EXPORT_PROPS) copy.setAttribute(prop, style.getPropertyValue(prop));
    copy.removeAttribute("style");
  });
  marked.forEach((item, index) => item.setAttribute("class", classes[index]));
  clone.querySelectorAll(".node").forEach((item) => item.removeAttribute("style"));
  const width = lastLayout.width + EXPORT_PAD * 2;
  const height = lastLayout.height + EXPORT_PAD * 2;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const world = clone.querySelector(".world");
  world.setAttribute("transform", `translate(${EXPORT_PAD} ${EXPORT_PAD})`);
  const background = getComputedStyle(canvasEl).backgroundColor;
  world.before(svgEl("rect", { width, height, fill: background }));
  return new XMLSerializer().serializeToString(clone);
}

function exportPng() {
  const text = diagramSvgText();
  if (!text) return;
  const image = new Image();
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  image.onload = () => {
    const canvas = document.createElement("canvas");
    const width = lastLayout.width + EXPORT_PAD * 2;
    const height = lastLayout.height + EXPORT_PAD * 2;
    const scale = Math.min(2, 8000 / Math.max(width, height));
    canvas.width = width * scale;
    canvas.height = height * scale;
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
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
  image.onerror = () => setStatus("Could not export the PNG.", true);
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
function snippetName(content) {
  const text = content.trim();
  let base = "snippet";
  let ext = "yaml";
  if (text.startsWith("{")) {
    ext = /"resource"\s*:/.test(text) ? "tf.json" : "json";
  } else if (/^\s*(resource|data|module|provider|variable|terraform)\b/m.test(text)) {
    ext = "tf";
  } else if (/^\s*kind:\s*Kustomization\b/m.test(text)) {
    base = "kustomization";
  }
  let name = `${base}.${ext}`;
  for (let n = 2; files.has(name); n += 1) name = base === "kustomization" ? `overlay-${n}/${base}.${ext}` : `${base}-${n}.${ext}`;
  return name;
}

document.getElementById("add-paste").addEventListener("click", () => {
  const editor = document.getElementById("paste");
  const content = editor.value;
  if (!content.trim()) {
    setStatus("Paste a snippet first.", true);
    return;
  }
  startCustom();
  const name = snippetName(content);
  noteScan(name, false);
  addFile(name, content);
  editor.value = "";
  markSample(null);
  diagramTitle = "Custom diagram";
  renderFileList();
  face("listen");
  setStatus(`Added ${techFor(name, content)} snippet`, false);
});

document.getElementById("draw").addEventListener("click", () => {
  closeSidebar();
  draw();
});
function clearSource() {
  files.clear();
  resetScan();
  resetFileFilters();
  markSample(null);
  diagramTitle = "Untitled diagram";
  document.getElementById("group-by").value = "";
  resetDiagram();
  renderFileList();
  hideStatus();
  face("idle");
}

document.getElementById("clear").addEventListener("click", clearSource);
document.getElementById("change-source").addEventListener("click", clearSource);
document.getElementById("home").addEventListener("click", (event) => {
  event.preventDefault();
  closeSidebar();
  clearSource();
});
document.getElementById("file-search").addEventListener("input", (event) => {
  fileQuery = event.target.value.trim().toLowerCase();
  renderFileList();
});
document.getElementById("toggle-ignored").addEventListener("click", () => {
  showIgnored = !showIgnored;
  renderFileList();
});
document.querySelectorAll("[data-filter]").forEach((button) => {
  button.addEventListener("click", () => {
    fileFilter = button.dataset.filter;
    document.querySelectorAll("[data-filter]").forEach((item) => {
      item.setAttribute("aria-pressed", item === button ? "true" : "false");
    });
    showIgnored = false;
    renderFileList();
  });
});
fileListEl.addEventListener("scroll", paintFileWindow);
document.getElementById("draw-clustered").addEventListener("click", async () => {
  if (!pendingGraph) return;
  graphMode = "clustered";
  document.getElementById("scale-choice").hidden = true;
  const data = pendingGraph;
  pendingGraph = null;
  sourceGraph = data;
  await renderGraph(clusteredGraph(data));
  setStatus("Clustered overview ready", false);
  face("ok");
});
document.getElementById("draw-full").addEventListener("click", async () => {
  if (!pendingGraph) return;
  graphMode = "full";
  document.getElementById("scale-choice").hidden = true;
  const data = pendingGraph;
  pendingGraph = null;
  sourceGraph = data;
  await renderGraph(data);
  setStatus("Diagram generated", false);
  face("ok");
});
document.getElementById("cluster-back").addEventListener("click", async () => {
  if (!sourceGraph) return;
  openCluster = null;
  document.getElementById("cluster-back").hidden = true;
  await renderGraph(clusteredGraph(sourceGraph));
});
document.getElementById("group-by").addEventListener("change", () => {
  if (files.size && (lastGraph || pendingGraph)) draw();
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
  const button = event.target.closest("[data-export]");
  if (!button) return;
  const kind = button.dataset.export;
  if (!lastGraph) {
    setStatus("Draw a diagram before exporting", false, true);
    statusTimer = setTimeout(hideStatus, 2400);
    return;
  }
  if (kind === "svg") download("infradiagram.svg", diagramSvgText(), "image/svg+xml");
  if (kind === "png") exportPng();
  if (kind === "json") download("infradiagram.json", JSON.stringify(sourceGraph || lastGraph, null, 2), "application/json");
  if (kind === "mermaid") download("infradiagram.mmd", lastMermaid);
  if (kind === "dot") download("infradiagram.dot", lastDot);
  setStatus(`Exported diagram as ${kind.toUpperCase()}`, false);
});

document.getElementById("zoom-in").addEventListener("click", () => zoomBy(view.scale + 0.1));
document.getElementById("zoom-out").addEventListener("click", () => zoomBy(view.scale - 0.1));
document.getElementById("zoom-fit").addEventListener("click", () => {
  const svg = diagramEl.querySelector("svg");
  if (!svg || !lastLayout) {
    view = { x: 0, y: 0, scale: 1 };
    updateZoomReadout();
    return;
  }
  fitView(svg, lastLayout.width, lastLayout.height);
});
document.getElementById("relayout").addEventListener("click", async (event) => {
  compactLayout = !compactLayout;
  event.currentTarget.setAttribute("aria-pressed", compactLayout ? "true" : "false");
  if (lastGraph) await renderGraph(lastGraph);
  setStatus(compactLayout ? "Compact layout enabled" : "Expanded layout enabled", false);
});
document.getElementById("grid-toggle").addEventListener("click", (event) => {
  const on = canvasEl.classList.toggle("no-grid") === false;
  event.currentTarget.setAttribute("aria-pressed", on ? "true" : "false");
});

document.getElementById("theme-toggle").addEventListener("click", () => {
  applyTheme(document.documentElement.classList.contains("dark") ? "light" : "dark");
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  closeSidebar();
  exportMenu.hidden = true;
  exportBtn.setAttribute("aria-expanded", "false");
  if (selectedId) {
    selectedId = null;
    paintSelection(diagramEl.querySelector("svg"));
  }
});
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
