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
let sawGit = false;
let showIgnored = false;
let fileQuery = "";
let fileFilter = "all";
let visibleRows = [];
let graphMode = "auto";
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
const MAX_FILE_BYTES = 1_000_000;
const stateEl = document.getElementById("canvas-state");
let busy = null;
let failure = null;
let scanToken = 0;
let samplesOpen = false;
let repoConfig = null;
let layoutDirection = "LR";
let redacted = false;
let showChecks = true;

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

function contentTech(path, content) {
  const name = path.split("/").pop();
  const lower = name.toLowerCase();
  if (lower.endsWith(".tf") || lower.endsWith(".tf.json")) return "TF";
  if (name === "Kustomization" || name === "kustomization.yaml" || name === "kustomization.yml") return "K8S";
  const text = content || "";
  if (text.trimStart().startsWith("{")) return /"Resources"\s*:\s*\{/.test(text) ? "CFN" : null;
  if (lower.endsWith(".json")) return null;
  if (/^["']?Resources["']?\s*:/m.test(text)) return "CFN";
  if ((lower.endsWith(".yaml") || lower.endsWith(".yml")) && /^["']?apiVersion["']?\s*:/m.test(text) && /^["']?kind["']?\s*:/m.test(text)) {
    return path.split("/").slice(0, -1).includes("templates") && text.includes("{{") ? null : "K8S";
  }
  return null;
}

function techFor(path, content) {
  return contentTech(path, content) || "K8S";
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
  drawBtn.disabled = files.size === 0 || Boolean(busy);
  drawBtn.textContent = busy && busy.kind === "draw" ? "Drawing…" : "Draw diagram";
  paintCanvasState();
  emptyState.hidden = Boolean(lastGraph) || Boolean(pendingGraph) || !stateEl.hidden;
  const custom = !activeSample && files.size > 0;
  const title = custom && repoConfig?.title ? repoConfig.title : custom ? `Custom (${formatCount(files.size)} file${files.size === 1 ? "" : "s"})` : diagramTitle;
  document.getElementById("diagram-title").textContent = title;
  const dot = document.getElementById("diagram-dot");
  dot.style.backgroundColor = activeSample ? TECH_COLORS[sampleTech[activeSample]] || "" : custom ? "#6f7f5a" : "";
  document.getElementById("change-source").hidden = files.size === 0 && ignoredPaths.length === 0;
  const toggle = document.getElementById("toggle-samples");
  if (!custom) samplesOpen = false;
  sidebar.classList.toggle("custom", custom && !samplesOpen);
  toggle.hidden = !custom;
  toggle.textContent = samplesOpen ? "Hide" : "Show";
  toggle.setAttribute("aria-expanded", !custom || samplesOpen ? "true" : "false");
  document.getElementById("samples").hidden = custom && !samplesOpen;
}

function paintCanvasState() {
  let mode = null;
  let title = "";
  let copy = "";
  let action = "";
  if (busy) {
    mode = "loading";
    title = busy.title;
    copy = busy.copy;
  } else if (failure) {
    mode = "error";
    title = failure.title;
    copy = failure.copy;
    action = files.size ? "Try again" : "";
  } else if (!lastGraph && !pendingGraph && files.size) {
    mode = "ready";
    title = `${noun(files.size, "infrastructure file")} ready`;
    copy = "Draw the diagram to see the resources in these files.";
    action = "Draw diagram";
  } else if (!lastGraph && !pendingGraph && ignoredPaths.length) {
    mode = "error";
    title = "No infrastructure files found";
    copy = `None of the ${noun(ignoredPaths.length, "file")} looked like Terraform, CloudFormation, or Kubernetes.`;
  }
  stateEl.hidden = !mode;
  if (!mode) return;
  stateEl.className = `canvas-state ${mode}`;
  document.getElementById("state-title").textContent = title;
  document.getElementById("state-copy").textContent = copy;
  const primary = document.getElementById("state-action");
  const dismiss = document.getElementById("state-dismiss");
  primary.hidden = !action;
  primary.textContent = action;
  dismiss.hidden = !(failure && lastGraph);
  document.getElementById("state-actions").hidden = primary.hidden && dismiss.hidden;
}

function setBusy(kind, title, copy) {
  busy = { kind, title, copy };
  failure = null;
  hideStatus();
  syncControls();
}

function fail(title, copy) {
  busy = null;
  failure = { title, copy };
  hideStatus();
  face("fail");
  syncControls();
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
        failure = null;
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
  summary.textContent = `${noun(files.size + ignoredPaths.length, "file")} scanned → ${noun(files.size, "infrastructure file")} (${ignoredPaths.length.toLocaleString()} ignored)`;
  gitNotice.hidden = !sawGit;
  tools.hidden = files.size < 6 && !fileQuery && fileFilter === "all";
  ignoredToggle.hidden = ignoredPaths.length === 0;
  ignoredToggle.textContent = showIgnored ? "Show infrastructure files" : "View skipped";
  visibleRows = rowsForView();
  fileListEl.hidden = visibleRows.length === 0;
  fileListEl.innerHTML = `<div class="file-window"></div>`;
  fileListEl.scrollTop = 0;
  syncControls();
  paintFileWindow();
}

function noteScan(path, ignored) {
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

function clearConfig() {
  if (!repoConfig) return;
  repoConfig = null;
  document.getElementById("view").value = "resources";
  const select = document.getElementById("group-by");
  select.querySelector("[data-config]")?.remove();
  select.value = "";
}

function globPattern(pattern) {
  const body = escapeRegex(pattern).replace(/\\\*/g, ".*").replace(/\\\?/g, ".");
  return new RegExp(`^${body}$`);
}

function configIgnores(path) {
  if (!repoConfig || !path.startsWith(repoConfig.prefix)) return false;
  const parts = path.slice(repoConfig.prefix.length).split("/");
  const prefixes = parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  return repoConfig.ignore.some((rule) => (rule.scoped ? prefixes : parts).some((item) => rule.test.test(item)));
}

async function loadConfig(path, file) {
  const content = await file.text();
  const res = await fetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Could not read .infradiagram.yml");
  clearConfig();
  const base = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
  const ignore = (data.ignore || [])
    .map((rule) => rule.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .map((rule) => ({ scoped: rule.includes("/"), test: globPattern(rule) }));
  repoConfig = { path, content, prefix: base, ignore, title: data.title };
  document.getElementById("view").value = data.view || "resources";
  const select = document.getElementById("group-by");
  if (data.group_by) {
    if (!Array.from(select.options).some((option) => option.value === data.group_by)) {
      const option = new Option(`Tag: ${data.group_by.slice(4)}`, data.group_by);
      option.dataset.config = "true";
      select.append(option);
    }
    select.value = data.group_by;
  }
}

function resetScan() {
  clearConfig();
  ignoredPaths = [];
  sawGit = false;
  showIgnored = false;
}

function joinPath(base, rel) {
  const parts = base.split("/").slice(0, -1);
  for (const part of rel.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function keepKustomizePatches(others) {
  for (const [path, content] of Array.from(files.entries())) {
    if (!/(^|\/)(kustomization\.ya?ml|Kustomization)$/.test(path)) continue;
    for (const match of content.matchAll(/^\s*-\s*(?:path:\s*)?["']?([^"'\s#]+)|^\s+path:\s*["']?([^"'\s#]+)/gm)) {
      const target = joinPath(path, match[1] || match[2]);
      for (const candidate of [target, `${target}.yaml`, `${target}.yml`]) {
        if (!others.has(candidate)) continue;
        files.set(candidate, others.get(candidate));
        others.delete(candidate);
      }
    }
  }
}

async function scanFiles(entries) {
  if (!entries.length) return;
  const token = ++scanToken;
  drawToken += 1;
  startCustom();
  const others = new Map();
  const candidates = [];
  const seen = new Set(ignoredPaths);
  const configEntry = entries
    .filter((entry) => /(^|\/)\.infradiagram\.ya?ml$/.test(cleanPath(entry.path)) && !skipReason(entry.path))
    .sort((a, b) => a.path.split("/").length - b.path.split("/").length)[0];
  if (configEntry) {
    try {
      await loadConfig(cleanPath(configEntry.path), configEntry.file);
    } catch (err) {
      if (token !== scanToken) return;
      fail("Could not read .infradiagram.yml", err.message);
      return;
    }
    if (token !== scanToken) return;
  }
  for (const entry of entries) {
    const path = cleanPath(entry.path);
    if (seen.has(path) || entry === configEntry) continue;
    seen.add(path);
    const skip = Boolean(skipReason(path)) || entry.file.size > MAX_FILE_BYTES || configIgnores(path);
    noteScan(path, skip);
    if (!skip) candidates.push({ path, file: entry.file });
  }
  const isKustomization = (path) => /(^|\/)(kustomization\.ya?ml|Kustomization)$/.test(path);
  const mayPatch = candidates.some((item) => isKustomization(item.path)) || Array.from(files.keys()).some(isKustomization);
  for (let i = 0; i < candidates.length; i += 200) {
    setBusy("scan", "Scanning files…", `Checked ${i.toLocaleString()} of ${candidates.length.toLocaleString()} candidate files`);
    const batch = candidates.slice(i, i + 200);
    const contents = await Promise.all(batch.map((item) => item.file.text().catch(() => null)));
    if (token !== scanToken) return;
    batch.forEach((item, index) => {
      const content = contents[index];
      if (content == null || content.includes("\0")) ignoredPaths.push(item.path);
      else if (contentTech(item.path, content)) addFile(item.path, content);
      else if (mayPatch && content.length < 50_000) others.set(item.path, content);
      else ignoredPaths.push(item.path);
    });
  }
  keepKustomizePatches(others);
  for (const path of others.keys()) ignoredPaths.push(path);
  busy = null;
  failure = null;
  markSample(null);
  diagramTitle = "Custom diagram";
  renderFileList();
  face("listen");
  if (lastGraph) reportAdded();
}

async function readChosen(fileList, useRelative) {
  const chosen = Array.from(fileList || []);
  await scanFiles(chosen.map((file) => ({ file, path: useRelative && file.webkitRelativePath ? file.webkitRelativePath : file.name })));
}

async function collectEntry(entry, prefix, out) {
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    out.push({ file, path: prefix + file.name });
    return;
  }
  if (!entry.isDirectory) return;
  const reader = entry.createReader();
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return;
    for (const child of batch) await collectEntry(child, `${prefix}${entry.name}/`, out);
  }
}

async function readDrop(dataTransfer) {
  const items = Array.from(dataTransfer.items || []);
  const entries = items.map((item) => item.webkitGetAsEntry && item.webkitGetAsEntry()).filter(Boolean);
  if (!entries.length) {
    await readChosen(dataTransfer.files, false);
    return;
  }
  setBusy("scan", "Scanning files…", "Listing the dropped folder");
  const out = [];
  try {
    for (const entry of entries) await collectEntry(entry, "", out);
  } catch (err) {
    fail("Could not read that folder", "Try Browse folder instead.");
    return;
  }
  busy = null;
  if (!out.length) syncControls();
  await scanFiles(out);
}

async function loadSample(id) {
  const token = ++scanToken;
  drawToken += 1;
  setBusy("draw", "Loading sample…", "Fetching the sample files");
  face("listen");
  const sampleRes = await fetch(`/api/samples/${id}`).catch(() => null);
  if (token !== scanToken) return;
  if (!sampleRes || !sampleRes.ok) {
    fail("Could not load that sample", sampleRes ? "The server could not find the sample files." : OFFLINE);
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
  busy = null;
  renderFileList();
  closeSidebar();
  await draw(`Loaded "${payload.label || "sample"}"`);
}

const OFFLINE = "The infradiagram server did not respond. Check that infradiagram serve is still running, then try again.";
const FALLBACK_SAMPLES = [
  { id: "terraform-web", label: "Terraform web app", detail: "A VPC, subnet, security group, web instance, and asset bucket.", tech: "TF" },
  { id: "cloudformation-api", label: "CloudFormation API stack", detail: "A function, the role it assumes, and the bucket it reads.", tech: "CFN" },
  { id: "kustomize-shop", label: "Kustomize shop overlay", detail: "A deployment, service, config map, and secret.", tech: "K8S" },
];

const API_VERSION = 5;
const STALE = "The running server is older than this page. Stop infradiagram serve and start it again.";

async function loadSamples() {
  let samples = FALLBACK_SAMPLES;
  try {
    const res = await fetch("/api/samples");
    if (res.ok) {
      const data = await res.json();
      samples = data.samples || FALLBACK_SAMPLES;
      if (data.api !== API_VERSION && !busy) fail("Restart the server", STALE);
    }
  } catch (err) {
    samples = FALLBACK_SAMPLES;
  }
  const box = document.getElementById("samples");
  box.innerHTML = "";
  for (const sample of samples) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sample";
    button.dataset.sample = sample.id;
    button.setAttribute("aria-pressed", sample.id === activeSample ? "true" : "false");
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
  diagramEl.classList.toggle("lod-low", view.scale < 0.45 && Boolean(lastGraph && (lastGraph.nodes || []).length > 250));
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
  if (node.provider === "service") return "SVC";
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

function metadataName(doc) {
  const block = /^metadata:[ \t]*\n((?:[ \t]+.*\n?|\n)*)/m.exec(doc);
  if (!block) return null;
  const lines = block[1].split("\n").filter((line) => line.trim());
  if (!lines.length) return null;
  const indent = lines[0].search(/\S/);
  for (const line of lines) {
    if (line.search(/\S/) !== indent) continue;
    const match = /^\s*name:\s*["']?([^"'#\s]+)["']?/.exec(line);
    if (match) return match[1];
  }
  return null;
}

function definitionFor(node) {
  if (redacted || node.provider === "service") return "";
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
    const named = same.filter((item) => metadataName(item) === node.name);
    const namespace = (node.scope || "").replace(/^ns: /, "");
    const doc = named.find((item) => new RegExp(`^\\s+namespace:\\s*["']?${escapeRegex(namespace)}["']?\\s*$`, "m").test(item)) || named[0] || same[0];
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

function relatedGraph(node, scope) {
  const graph = sourceGraph || lastGraph;
  const edges = graph.edges || [];
  const links = new Map();
  for (const edge of edges) {
    const [from, to] = scope === "dependencies" ? [edge.from, edge.to] : [edge.to, edge.from];
    if (!links.has(from)) links.set(from, []);
    links.get(from).push(to);
  }
  const queue = (node.copies || [node]).map((copy) => copy.id);
  const seen = new Set(queue);
  for (let i = 0; i < queue.length; i += 1) {
    for (const next of links.get(queue[i]) || []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return {
    nodes: (graph.nodes || []).filter((item) => seen.has(item.id)).map((item) => ({ ...item, group: null })),
    edges: edges.filter((edge) => seen.has(edge.from) && seen.has(edge.to)),
  };
}

async function showRelated(node, graph, label) {
  clusterTrail.push({ view: lastGraph, key: `${label} of ${node.name}`, back: "← Back" });
  syncClusterBack();
  const view = graph.nodes.length > CLUSTER_LIMIT ? clusteredGraph(graph) : mergeRepeats(graph);
  await renderGraph(view);
  setStatus(`${label} of ${node.name}`, false);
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
  if (node.owner) body.append(detailField("Owner", node.owner));
  if (node.members) {
    const field = el("div");
    field.append(el("span", "detail-key", `Includes ${noun(node.members.length, "resource")}`));
    for (const member of node.members) field.append(el("span", "detail-val detail-copy", member));
    body.append(field);
  }
  const findings = findingsFor(node);
  if (findings.length) {
    const field = el("div");
    field.append(el("span", "detail-key", "Checks"));
    for (const finding of findings) field.append(el("span", `detail-val detail-copy finding ${finding.severity}`, finding.message));
    body.append(field);
  }
  const tags = Object.entries(node.tags || {});
  if (tags.length) body.append(detailField("Tags", tags.map(([key, value]) => `${key}=${value}`).join("  ")));
  const outgoing = edges.filter((edge) => edge.from === node.id).map((edge) => edge.to);
  const incoming = edges.filter((edge) => edge.to === node.id).map((edge) => edge.from);
  if (outgoing.length) body.append(detailLinks("Uses", outgoing));
  if (incoming.length) body.append(detailLinks("Used by", incoming));
  const reach = el("div", "detail-links");
  for (const [scope, label] of [["dependencies", "Dependencies"], ["dependents", "Dependents"]]) {
    const result = relatedGraph(node, scope);
    const count = mergeRepeats(result).nodes.length - 1;
    if (count <= 0) continue;
    const button = el("button", "", `${label} (${count.toLocaleString()})`);
    button.type = "button";
    button.title = scope === "dependencies" ? "Everything this resource relies on" : "Everything that relies on this resource";
    button.addEventListener("click", () => showRelated(node, result, label));
    reach.append(button);
  }
  if (reach.childElementCount) {
    const field = el("div");
    field.append(el("span", "detail-key", "Trace"), reach);
    body.append(field);
  }
  const code = definitionFor(node);
  if (code) {
    const field = el("div");
    const key = el("span", "detail-key", "Definition");
    field.append(key, el("pre", "", code));
    body.append(field);
  }
  const copies = node.copies || [node];
  if (copies.length > 1) {
    const field = el("div");
    field.append(el("span", "detail-key", `Defined in ${copies.length} places`));
    for (const copy of copies) {
      const line = el("span", "detail-val detail-copy", `${copy.source} · ${copy.scope || "default"}`);
      line.title = copy.source;
      field.append(line);
    }
    body.append(field);
  } else {
    body.append(detailField("Source", node.source));
  }
  detailEl.append(head, body);
}

function focusNode(svg, focus) {
  const near = focus ? neighbors(focus, lastGraph.edges || []) : null;
  svg.querySelectorAll(".node").forEach((nodeEl) => {
    const id = nodeEl.getAttribute("data-id");
    nodeEl.classList.toggle("selected", id === selectedId);
    nodeEl.classList.toggle("dim", Boolean(near) && !near.has(id));
  });
  svg.querySelectorAll(".edge").forEach((edgeEl) => {
    const linked = Boolean(focus) && (edgeEl.getAttribute("data-from") === focus || edgeEl.getAttribute("data-to") === focus);
    edgeEl.classList.toggle("active", linked);
    edgeEl.classList.toggle("dim", Boolean(focus) && !linked);
    edgeEl.setAttribute("marker-end", `url(#arrow-${linked ? "active" : edgeEl.dataset.kind})`);
    if (linked) edgeEl.parentNode.append(edgeEl);
  });
}

function paintSelection(svg) {
  if (!lastGraph || !svg) return;
  focusNode(svg, selectedId);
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

function mergeRepeats(data) {
  const nodes = data.nodes || [];
  const first = new Map();
  const alias = new Map();
  const merged = [];
  for (const node of nodes) {
    const key = JSON.stringify([node.provider, node.type, node.name, node.group || ""]);
    const kept = first.get(key);
    if (!kept) {
      const copy = { ...node, copies: [node] };
      first.set(key, copy);
      merged.push(copy);
      alias.set(node.id, node.id);
      continue;
    }
    kept.copies.push(node);
    alias.set(node.id, kept.id);
  }
  if (merged.length === nodes.length) return data;
  const seen = new Set();
  const edges = [];
  for (const edge of data.edges || []) {
    const from = alias.get(edge.from) || edge.from;
    const to = alias.get(edge.to) || edge.to;
    const key = JSON.stringify([from, to, edge.kind]);
    if (from === to || seen.has(key)) continue;
    seen.add(key);
    edges.push({ ...edge, from, to });
  }
  return { ...data, nodes: merged, edges };
}

const APP_LABELS = ["app.kubernetes.io/name", "app.kubernetes.io/instance", "app", "k8s-app", "application", "App", "Application"];

function appLabel(node) {
  const tags = node.tags || {};
  for (const key of APP_LABELS) if (tags[key]) return tags[key];
  return "";
}

function groupByApp(data) {
  const nodes = data.nodes || [];
  if (nodes.length < 8 || nodes.some((node) => node.group)) return data;
  const owner = new Map();
  for (const node of nodes) {
    const label = appLabel(node);
    if (label) owner.set(node.id, label);
  }
  const known = Array.from(new Set(owner.values())).sort((a, b) => b.length - a.length);
  const names = new Map();
  for (const node of nodes) {
    if (owner.has(node.id)) continue;
    const name = String(node.name || "");
    const match = known.find((app) => name === app || name.startsWith(`${app}-`));
    if (match) owner.set(node.id, match);
    else names.set(node.id, name);
  }
  // Unlabeled resources that share a name or a leading prefix belong together.
  const prefixes = new Map();
  for (const name of names.values()) {
    const parts = name.split(/[-_.]/);
    for (let i = 1; i <= parts.length; i += 1) {
      const prefix = parts.slice(0, i).join("-");
      prefixes.set(prefix, (prefixes.get(prefix) || 0) + 1);
    }
  }
  for (const [id, name] of names) {
    const parts = name.split(/[-_.]/);
    for (let i = parts.length; i >= 1; i -= 1) {
      const prefix = parts.slice(0, i).join("-");
      const count = prefixes.get(prefix);
      if (count > 1 && count <= Math.max(12, nodes.length / 3) && prefix.length > 2) {
        owner.set(id, prefix);
        break;
      }
    }
  }
  for (const edge of data.edges || []) {
    if (owner.has(edge.from) && !owner.has(edge.to)) owner.set(edge.to, owner.get(edge.from));
    else if (owner.has(edge.to) && !owner.has(edge.from)) owner.set(edge.from, owner.get(edge.to));
  }
  const sizes = new Map();
  for (const app of owner.values()) sizes.set(app, (sizes.get(app) || 0) + 1);
  const apps = Array.from(sizes).filter(([, size]) => size > 1).map(([app]) => app);
  if (apps.length < 2) {
    if (new Set(nodes.map((node) => node.type)).size < 2) return data;
    return { ...data, nodes: nodes.map((node) => ({ ...node, group: node.type })) };
  }
  const keep = new Set(apps);
  const grouped = nodes.map((node) => ({ ...node, group: keep.has(owner.get(node.id)) ? owner.get(node.id) : "Other" }));
  grouped.sort((a, b) => (a.group === "Other") - (b.group === "Other") || a.group.localeCompare(b.group));
  return { ...data, nodes: grouped };
}

const CLUSTER_LIMIT = 250;
let clusterTrail = [];

function clusterKeys(nodes) {
  const dirs = nodes.map((node) => (node.source || "").split("/").slice(0, -1));
  let shared = 0;
  while (dirs.length && dirs[0][shared] !== undefined && dirs.every((dir) => dir[shared] === dirs[0][shared])) shared += 1;
  const options = [
    nodes.map((node) => node.group || "Other"),
    dirs.map((dir) => dir[shared] || dir[shared - 1] || "project"),
    nodes.map((node) => node.category || "Other"),
    nodes.map((node) => node.type),
    nodes.map((node) => (node.source || "").split("/").pop()),
  ];
  for (const keys of options) {
    if (new Set(keys).size > 1) return keys;
  }
  return nodes.map((node, index) => `Part ${Math.floor(index / CLUSTER_LIMIT) + 1}`);
}

function tally(nodes, keyOf) {
  const counts = new Map();
  for (const node of nodes) {
    const key = keyOf(node);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts).sort((a, b) => b[1] - a[1]);
}

function clusteredGraph(data) {
  const source = data.nodes || [];
  const keys = clusterKeys(source);
  const owners = new Map(source.map((node, index) => [node.id, keys[index]]));
  const groups = new Map();
  for (const node of source) {
    const key = owners.get(node.id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(node);
  }
  const nodes = Array.from(groups, ([key, members]) => ({
    id: `cluster:${key}`,
    label: `${key} · ${members.length}`,
    type: "cluster",
    name: key,
    source: key,
    cluster: key,
    category: "Cluster",
    count: members.length,
    tech: nodeTech(members[0]),
    kinds: tally(members, (node) => node.type),
    categories: tally(members, (node) => node.category || "Other"),
  }));
  const links = new Map();
  for (const edge of data.edges || []) {
    const from = owners.get(edge.from);
    const to = owners.get(edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    const id = JSON.stringify([from, to]);
    const link = links.get(id);
    if (link) link.count += 1;
    else links.set(id, { from: `cluster:${from}`, to: `cluster:${to}`, kind: edge.kind, count: 1 });
  }
  return { nodes, edges: Array.from(links.values()), clustered: true, base: data, owners };
}

function graphForCluster(view, key) {
  const nodes = (view.base.nodes || []).filter((node) => view.owners.get(node.id) === key);
  const ids = new Set(nodes.map((node) => node.id));
  const edges = (view.base.edges || []).filter((edge) => ids.has(edge.from) && ids.has(edge.to));
  const inner = { nodes, edges };
  return nodes.length > CLUSTER_LIMIT ? clusteredGraph(inner) : groupByApp(mergeRepeats(inner));
}

function syncClusterBack() {
  const back = document.getElementById("cluster-back");
  back.hidden = clusterTrail.length === 0;
  const current = clusterTrail[clusterTrail.length - 1];
  if (current?.back) back.textContent = current.back;
  else back.textContent = clusterTrail.length > 1 ? `← ${clusterTrail[clusterTrail.length - 2].key}` : "← All clusters";
}

function layoutInWorker(nodes, edges) {
  const compact = compactLayout;
  const direction = layoutDirection;
  if (nodes.length < 180 || typeof Worker === "undefined") return Promise.resolve(layoutGraph(nodes, edges, compact, direction));
  return new Promise((resolve) => {
    const worker = new Worker(document.querySelector('script[src*="/static/diagram-layout.js"]').src);
    worker.onmessage = (event) => {
      worker.terminate();
      resolve(event.data);
    };
    worker.onerror = () => {
      worker.terminate();
      resolve(layoutGraph(nodes, edges, compact, direction));
    };
    worker.postMessage({ nodes, edges, compact, direction });
  });
}

function svgText(className, x, y, text, attrs) {
  const node = svgEl("text", { class: className, x, y, ...attrs });
  node.textContent = text;
  return node;
}

function edgePath(from, to) {
  const gap = 4;
  const stacked = (layoutDirection === "TB" || layoutDirection === "BT") && (to.y >= from.y + from.h || to.y + to.h <= from.y);
  if (!stacked && to.x >= from.x + from.w) {
    const x1 = from.x + from.w + 2;
    const y1 = from.y + from.h / 2;
    const x2 = to.x - gap;
    const y2 = to.y + to.h / 2;
    const mid = (x1 + x2) / 2;
    return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
  }
  if (!stacked && to.x + to.w <= from.x) {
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

const CATEGORY_COLORS = {
  Network: "#4a6f8a",
  Compute: "#6b5b7b",
  Config: "#6f7f5a",
  Scaling: "#a07a3c",
  Security: "#9a5a52",
  Database: "#4f7f7a",
  Storage: "#7d6e5d",
  Messaging: "#8a6a78",
  Other: "#a3a8ad",
};

function categoryColor(category) {
  return CATEGORY_COLORS[category] || CATEGORY_COLORS.Other;
}

const SHORT_KINDS = { Deployment: "Deploy", Service: "Svc", HTTPRoute: "Routes", ConfigMap: "Config", ServiceAccount: "SA", ScaledObject: "Scale", StatefulSet: "Sts" };

function shortKind(type) {
  return SHORT_KINDS[type] || String(type).split(/::|_/).pop();
}

function mixSummary(kinds) {
  const parts = [];
  for (const [type, n] of kinds.slice(0, 3)) {
    const next = [...parts, `${n} ${shortKind(type)}`].join(" · ");
    if (parts.length && next.length > 30) break;
    parts.push(`${n} ${shortKind(type)}`);
  }
  return clip(parts.join(" · "), 30);
}

function findingsFor(node) {
  return (node.copies || [node]).flatMap((copy) => copy.findings || []).filter((f, i, all) => all.findIndex((o) => o.rule === f.rule && o.message === f.message) === i);
}

function nodeSubtitle(node) {
  if (node.cluster) return noun(node.count, "resource");
  if (node.members) return node.owner ? `${node.owner} · ${noun(node.members.length, "resource")}` : noun(node.members.length, "resource");
  return node.type;
}

function renderNode(item) {
  const { node, x, y, w, h } = item;
  const tech = nodeTech(node);
  const tone = badgeClass(tech);
  const group = svgEl("g", { class: "node", "data-id": node.id, tabindex: "0", role: "button", "aria-label": node.label });
  const tip = svgEl("title");
  tip.textContent = node.label;
  const pillW = tech.length * 6 + 12;
  const copies = (node.copies || []).length;
  const kind = clip(node.category || "Other", 14);
  group.append(
    tip,
    svgEl("rect", { class: "card", x, y, width: w, height: h, rx: 12 }),
    svgEl("rect", { class: `pill ${tone}`, x: x + 12, y: y + 12, width: pillW, height: 17, rx: 4 }),
    svgText(`pill-text ${tone}`, x + 12 + pillW / 2, y + 24, tech, { "text-anchor": "middle" }),
    svgText("node-kind", x + w - 12, y + 24, kind, { "text-anchor": "end" }),
    svgText("node-name", x + 12, y + 49, clip(node.name || node.label, 22)),
    svgText("node-type", x + 12, y + 67, clip(nodeSubtitle(node), copies > 1 ? 19 : 24)),
  );
  if (node.cluster) {
    tip.textContent = `${node.name}\n${node.kinds.slice(0, 8).map(([type, n]) => `${n} ${type}`).join("\n")}`;
    group.append(svgText("node-mix", x + 12, y + 86, mixSummary(node.kinds)));
    let offset = x + 12;
    for (const [category, n] of node.categories) {
      const width = ((w - 24) * n) / node.count;
      group.append(svgEl("rect", { class: "mix", x: offset, y: y + 96, width, height: 5, fill: categoryColor(category) }));
      offset += width;
    }
  }
  if (!node.cluster) {
    group.append(svgEl("circle", { class: "kind-dot", cx: x + w - 12 - kind.length * 6 - 7, cy: y + 20.5, r: 3, fill: categoryColor(node.category) }));
  }
  if (showChecks && !node.cluster) {
    const severities = findingsFor(node).map((f) => f.severity);
    const worst = severities.includes("error") ? "error" : severities.includes("warning") ? "warning" : null;
    if (worst) {
      group.append(
        svgEl("circle", { class: `check-mark ${worst}`, cx: x + w - 4, cy: y + 4, r: 8 }),
        svgText("check-mark-text", x + w - 4, y + 8, "!", { "text-anchor": "middle" }),
      );
    }
  }
  if (copies > 1) {
    const label = `×${copies}`;
    const width = label.length * 6 + 10;
    group.append(
      svgEl("rect", { class: "copies", x: x + w - 12 - width, y: y + 55, width, height: 17, rx: 4 }),
      svgText("copies-text", x + w - 12 - width / 2, y + 67, label, { "text-anchor": "middle" }),
    );
  }
  return group;
}

const EDGE_KINDS = {
  traffic: "Traffic",
  scaling: "Scaling",
  identity: "Identity",
  reference: "Reference",
  depends_on: "Depends on",
};

function edgeKind(kind) {
  if (kind === "selector") return "traffic";
  return kind in EDGE_KINDS ? kind : "reference";
}

function paintLegend(kinds) {
  const legend = document.getElementById("legend");
  legend.innerHTML = "";
  for (const [kind, label] of Object.entries(EDGE_KINDS)) {
    if (!kinds.has(kind)) continue;
    const item = el("span", "legend-item");
    const line = svgEl("svg", { width: 22, height: 8, "aria-hidden": "true" });
    line.append(svgEl("path", { class: `edge ${kind}`, d: "M1 4h20" }));
    item.append(line, label);
    legend.append(item);
  }
  legend.hidden = kinds.size === 0;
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
  for (const kind of [...Object.keys(EDGE_KINDS), "active"]) {
    const marker = svgEl("marker", { id: `arrow-${kind}`, viewBox: "0 0 10 12", refX: 8, refY: 6, markerWidth: 10, markerHeight: 12, markerUnits: "userSpaceOnUse", orient: "auto" });
    marker.append(svgEl("path", { class: `arrow ${kind}`, d: "M3 1l5 5-5 5" }));
    defs.append(marker);
  }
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
  const kinds = new Set();
  const counts = [];
  const edgeLayer = svgEl("g", { class: "edges" });
  world.append(edgeLayer);
  for (const edge of edges) {
    const from = placed[edge.from];
    const to = placed[edge.to];
    const key = `${edge.from}->${edge.to}`;
    if (!from || !to || seen.has(key)) continue;
    seen.add(key);
    const kind = edgeKind(edge.kind);
    kinds.add(kind);
    edgeLayer.append(svgEl("path", {
      class: `edge ${kind}`,
      "data-kind": kind,
      d: edgePath(from, to),
      "marker-end": `url(#arrow-${kind})`,
      "data-from": edge.from,
      "data-to": edge.to,
    }));
    if (edge.count) {
      const path = edgeLayer.lastChild;
      const mid = path.getPointAtLength(path.getTotalLength() / 2);
      counts.push(svgText("edge-count", mid.x, mid.y + 4, String(edge.count), { "text-anchor": "middle" }));
    }
  }

  for (const item of Object.values(placed)) {
    const group = renderNode(item);
    const activate = () => {
      if (item.node.cluster && data.clustered) {
        clusterTrail.push({ view: data, key: item.node.cluster });
        syncClusterBack();
        renderGraph(graphForCluster(data, item.node.cluster));
        return;
      }
      selectedId = selectedId === item.node.id ? null : item.node.id;
      paintSelection(svg);
    };
    group.addEventListener("click", (event) => {
      event.stopPropagation();
      activate();
    });
    group.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "mouse" && !selectedId && !drag) focusNode(svg, item.node.id);
    });
    group.addEventListener("pointerleave", () => {
      if (!selectedId) focusNode(svg, null);
    });
    group.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      activate();
    });
    world.append(group);
  }

  world.append(...counts);
  svg.append(world);
  diagramEl.innerHTML = "";
  diagramEl.classList.toggle("large", nodes.length > 120);
  diagramEl.append(svg);
  paintLegend(kinds);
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
  busy = null;
  failure = null;
  renderToken += 1;
  lastGraph = null;
  sourceGraph = null;
  lastLayout = null;
  pendingGraph = null;
  clusterTrail = [];
  selectedId = null;
  graphMode = "auto";
  view = { x: 0, y: 0, scale: 1 };
  updateZoomReadout();
  document.getElementById("scale-choice").hidden = true;
  document.getElementById("cluster-back").hidden = true;
  diagramEl.hidden = true;
  diagramEl.innerHTML = "";
  warningsEl.hidden = true;
  document.getElementById("legend").hidden = true;
  showDetail(null, []);
  mermaidSource.hidden = true;
  syncControls();
}

function showWarnings(warnings) {
  warningsEl.hidden = !warnings.length;
  warningsEl.open = false;
  document.getElementById("warnings-summary").textContent = `${noun(warnings.length, "warning")} while reading files`;
  const list = document.getElementById("warnings-list");
  list.innerHTML = "";
  for (const warning of warnings.slice(0, 50)) list.append(el("li", "", warning));
  if (warnings.length > 50) list.append(el("li", "", `and ${(warnings.length - 50).toLocaleString()} more`));
}

async function draw(message) {
  if (files.size === 0) {
    setStatus("Add a file or load a sample first.", true);
    return;
  }
  const token = ++drawToken;
  const started = Date.now();
  const title = `Reading ${noun(files.size, "file")}…`;
  setBusy("draw", title, "Finding resources and the links between them");
  const ticker = setInterval(() => {
    if (token !== drawToken || !busy) return clearInterval(ticker);
    const seconds = Math.round((Date.now() - started) / 1000);
    busy.copy = `Finding resources and the links between them · ${seconds}s`;
    paintCanvasState();
  }, 1000);
  face("work");
  warningsEl.hidden = true;
  mermaidSource.hidden = true;
  pendingGraph = null;
  clusterTrail = [];
  document.getElementById("scale-choice").hidden = true;
  document.getElementById("cluster-back").hidden = true;
  showDetail(null, []);

  const snapshot = new Map(files);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120_000);
  let res;
  let data = {};
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    res = await fetch("/api/render", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        files: Array.from(snapshot.entries()).map(([path, content]) => ({ path, content })),
        group_by: document.getElementById("group-by").value || (repoConfig ? "none" : null),
        view: document.getElementById("view").value,
        config: repoConfig ? { path: repoConfig.path, content: repoConfig.content } : null,
      }),
    });
    data = await res.json().catch(() => ({}));
  } catch (err) {
    if (token !== drawToken) return;
    if (controller.signal.aborted) fail("The diagram took too long", "Reading these files took more than two minutes. Try a smaller folder.");
    else fail("Could not reach the server", OFFLINE);
    return;
  } finally {
    clearInterval(ticker);
    clearTimeout(timeout);
  }
  if (token !== drawToken) return;
  if (!res.ok) {
    const detail = typeof data.detail === "string" ? data.detail : `The server returned an error (${res.status}).`;
    fail("Could not draw the diagram", detail.charAt(0).toUpperCase() + detail.slice(1));
    return;
  }

  if (data.api !== API_VERSION) {
    fail("Restart the server", STALE);
    return;
  }
  drawnFiles = snapshot;
  layoutDirection = data.direction || "LR";
  redacted = Boolean(data.redacted);
  lastMermaid = data.mermaid || "";
  lastDot = data.dot || "";
  mermaidSource.textContent = lastMermaid;

  try {
    const count = (data.nodes || []).length;
    if (count > 1000 && graphMode === "auto") {
      resetDiagram();
      pendingGraph = data;
      document.getElementById("scale-copy").textContent = `${count.toLocaleString()} resources found. Choose a view before drawing.`;
      document.getElementById("scale-choice").hidden = false;
      syncControls();
      face("listen");
    } else {
      sourceGraph = data;
      const viewData = count > CLUSTER_LIMIT && graphMode !== "full" ? clusteredGraph(data) : mergeRepeats(data);
      setBusy("draw", `Laying out ${noun(count, "resource")}…`, "Placing cards on the canvas");
      await renderGraph(viewData);
      if (token !== drawToken) return;
      busy = null;
      syncControls();
      setStatus(message || (activeSample ? "Diagram updated" : "Diagram generated"), false);
      face("ok");
    }
  } catch (err) {
    fail("Could not draw the diagram", "The resources were read, but the layout failed.");
    mermaidSource.hidden = false;
  }

  showWarnings(data.warnings || []);
}

async function drawPending(mode) {
  if (!pendingGraph) return;
  graphMode = mode;
  document.getElementById("scale-choice").hidden = true;
  const data = pendingGraph;
  pendingGraph = null;
  sourceGraph = data;
  const token = drawToken;
  setBusy("draw", `Laying out ${noun(data.nodes.length, "resource")}…`, "Placing cards on the canvas");
  await new Promise((resolve) => setTimeout(resolve, 30));
  await renderGraph(mode === "full" ? mergeRepeats(data) : clusteredGraph(data));
  if (token !== drawToken) return;
  busy = null;
  syncControls();
  setStatus(mode === "full" ? "Diagram generated" : "Clustered overview ready", false);
  face("ok");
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
  let name = snippetName(content);
  if (!contentTech(name, content)) {
    setStatus("That snippet does not look like Terraform, CloudFormation, or Kubernetes.", true);
    return;
  }
  startCustom();
  name = snippetName(content);
  failure = null;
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
  scanToken += 1;
  files.clear();
  resetScan();
  resetFileFilters();
  markSample(null);
  diagramTitle = "Untitled diagram";
  document.getElementById("group-by").value = "";
  document.getElementById("view").value = "resources";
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
document.getElementById("toggle-samples").addEventListener("click", () => {
  samplesOpen = !samplesOpen;
  syncControls();
  paintFileWindow();
});
document.getElementById("draw-clustered").addEventListener("click", () => drawPending("clustered"));
document.getElementById("draw-full").addEventListener("click", () => drawPending("full"));
document.getElementById("state-action").addEventListener("click", () => draw());
document.getElementById("state-dismiss").addEventListener("click", () => {
  failure = null;
  syncControls();
});
document.getElementById("cluster-back").addEventListener("click", async () => {
  const previous = clusterTrail.pop();
  syncClusterBack();
  if (previous) await renderGraph(previous.view);
});
document.getElementById("checks-toggle").addEventListener("click", async (event) => {
  showChecks = !showChecks;
  event.currentTarget.setAttribute("aria-pressed", String(showChecks));
  if (!lastGraph) return;
  const keep = { ...view };
  const selected = selectedId;
  await renderGraph(lastGraph);
  view = keep;
  const svg = diagramEl.querySelector("svg");
  applyView(svg);
  if (selected) {
    selectedId = selected;
    paintSelection(svg);
  }
});
for (const id of ["group-by", "view"]) {
  document.getElementById(id).addEventListener("change", () => {
    if (files.size && !busy && (lastGraph || pendingGraph)) draw();
  });
}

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
loadSamples();
