const files = new Map();
const statusEl = document.getElementById("status");
const diagramEl = document.getElementById("diagram");
const warningsEl = document.getElementById("warnings");
const resourcesEl = document.getElementById("resources");
const fileListEl = document.getElementById("file-list");
const exportActions = document.getElementById("export-actions");
const mermaidSource = document.getElementById("mermaid-source");

let lastMermaid = "";
let lastDot = "";

if (window.mermaid) {
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
}

function setStatus(text, isError) {
  statusEl.hidden = false;
  statusEl.textContent = text;
  statusEl.classList.toggle("error", Boolean(isError));
}

function renderFileList() {
  fileListEl.innerHTML = "";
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
  renderFileList();
}

async function readInput(input, useRelative) {
  const chosen = Array.from(input.files || []);
  for (const file of chosen) {
    const path = useRelative && file.webkitRelativePath ? file.webkitRelativePath : file.name;
    addFile(path, await file.text());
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
    button.className = "secondary";
    button.textContent = sample.label;
    button.addEventListener("click", async () => {
      setStatus("Loading sample…", false);
      const sampleRes = await fetch(`/api/samples/${sample.id}`);
      if (!sampleRes.ok) {
        setStatus("Could not load that sample.", true);
        return;
      }
      const payload = await sampleRes.json();
      files.clear();
      for (const file of payload.files) addFile(file.path, file.content);
      await draw();
    });
    box.append(button);
  }
}

async function draw() {
  if (files.size === 0) {
    setStatus("Add a file or load a sample first.", true);
    return;
  }
  setStatus("Reading files…", false);
  diagramEl.hidden = true;
  warningsEl.hidden = true;
  exportActions.hidden = true;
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

  if (!window.mermaid) {
    setStatus("Diagram data is ready, but the renderer did not load.", true);
    mermaidSource.hidden = false;
    return;
  }

  try {
    const rendered = await mermaid.render("infragraph-diagram", lastMermaid);
    diagramEl.innerHTML = rendered.svg;
    diagramEl.hidden = false;
    statusEl.hidden = true;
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

document.getElementById("file-input").addEventListener("change", (event) => readInput(event.target, false));
document.getElementById("folder-input").addEventListener("change", (event) => readInput(event.target, true));
document.getElementById("add-paste").addEventListener("click", () => {
  const name = document.getElementById("paste-name").value.trim() || "main.tf";
  const content = document.getElementById("paste").value;
  if (!content.trim()) {
    setStatus("Paste some infrastructure code first.", true);
    return;
  }
  addFile(name, content);
  setStatus("File added. Draw the diagram when the list looks right.", false);
});
document.getElementById("draw").addEventListener("click", draw);
document.getElementById("clear").addEventListener("click", () => {
  files.clear();
  renderFileList();
  diagramEl.hidden = true;
  diagramEl.innerHTML = "";
  warningsEl.hidden = true;
  resourcesEl.innerHTML = "";
  exportActions.hidden = true;
  document.getElementById("resources-heading").hidden = true;
  mermaidSource.hidden = true;
  setStatus("Load a sample or add files to draw a diagram.", false);
});
document.getElementById("group-by").addEventListener("change", () => {
  if (files.size) draw();
});
document.getElementById("copy-mermaid").addEventListener("click", async () => {
  await navigator.clipboard.writeText(lastMermaid);
});
document.getElementById("download-mermaid").addEventListener("click", () => download("infragraph.mmd", lastMermaid));
document.getElementById("download-dot").addEventListener("click", () => download("infragraph.dot", lastDot));

loadSamples().catch(() => setStatus("Samples could not be loaded.", true));
