from __future__ import annotations

from pathlib import Path, PurePosixPath

from infragraph.config import CONFIG_NAMES, Config, redact_graph
from infragraph.grouping import apply_style, group_graph
from infragraph.ingest import content_kind, looks_binary, skip_reason
from infragraph.model import Graph
from infragraph.parsers.cloudformation import looks_like_cloudformation, parse_cloudformation
from infragraph.parsers.kustomize import kustomize_references, parse_kustomize
from infragraph.parsers.terraform import parse_terraform
from infragraph.style import Style


class ProjectError(Exception):
    pass


def read_path(root: Path, config: Config | None = None) -> dict[str, str]:
    root = root.resolve()
    if not root.exists():
        raise ProjectError(f"{root} does not exist")
    files: dict[str, str] = {}
    if root.is_file():
        files[root.name] = root.read_text(encoding="utf-8")
        return files

    base = config.path.parent if config and config.path else root
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        if skip_reason(rel):
            continue
        if config and config.ignore:
            scoped = path.relative_to(base).as_posix() if path.is_relative_to(base) else rel
            if config.ignores(scoped):
                continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        if looks_binary(text):
            continue
        files[rel] = text
    return files


def normalize_files(files: dict[str, str]) -> dict[str, str]:
    clean = {}
    for raw, content in files.items():
        path = PurePosixPath(str(raw).replace("\\", "/"))
        parts = [p for p in path.parts if p not in ("", ".", "..")]
        if not parts:
            continue
        clean["/".join(parts)] = content
    return clean


def select_files(files: dict[str, str]) -> tuple[dict[str, str], list[str]]:
    kept: dict[str, str] = {}
    skipped: list[str] = []
    others: dict[str, str] = {}
    for path, content in normalize_files(files).items():
        if skip_reason(path) or looks_binary(content) or PurePosixPath(path).name in CONFIG_NAMES:
            skipped.append(path)
        elif content_kind(path, content):
            kept[path] = content
        else:
            others[path] = content
    if others:
        # Kustomize patches can omit apiVersion or kind.
        for path in kustomize_references(kept):
            if path in others:
                kept[path] = others.pop(path)
        skipped.extend(others)
    return kept, skipped


def build_graph(
    files: dict[str, str],
    style: Style | None = None,
    group_by: str | None = None,
    config: Config | None = None,
) -> Graph:
    files, skipped = select_files(files)
    if not files:
        raise ProjectError("no infrastructure files to read")

    graph = Graph()
    tf_files = {p: c for p, c in files.items() if p.endswith(".tf")}
    if tf_files:
        parse_terraform(tf_files, graph)

    consumed = parse_kustomize(files, graph)

    cfn_files = {}
    for path, text in files.items():
        if path in consumed or path.endswith(".tf"):
            continue
        if looks_like_cloudformation(path, text):
            cfn_files[path] = text
    if cfn_files:
        parse_cloudformation(cfn_files, graph)

    if skipped:
        graph.warn(f"ignored {len(skipped)} file{'s' if len(skipped) != 1 else ''} that are not infrastructure")
    if not graph.nodes:
        raise ProjectError("no Terraform, CloudFormation, or Kubernetes resources found")

    style = style or Style()
    config = config or Config()
    apply_style(graph, [*config.hide, *style.hide], style.title or config.title)
    chosen = group_by or style.group_by or config.group_by
    if chosen:
        group_graph(graph, chosen, files)
    if not graph.nodes:
        raise ProjectError("every resource was hidden by the style or config file")
    graph.nodes.sort(key=lambda n: (n.source, n.id))
    graph.edges.sort(key=lambda e: (e.source, e.target, e.kind))
    return redact_graph(graph, config)
