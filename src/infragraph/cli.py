from __future__ import annotations

import fnmatch
from dataclasses import replace
from pathlib import Path

import typer

from infragraph import checks
from infragraph.config import MASK, VIEWS, Config, find_config, read_config, redact_graph
from infragraph.diff import Diff, diff_graphs, focus
from infragraph.gitref import checkout
from infragraph.model import Graph
from infragraph.project import ProjectError, build_graph, read_path
from infragraph.query import find_node, subgraph
from infragraph.render import render
from infragraph.render.summary import to_diff_json, to_markdown
from infragraph.services import service_view
from infragraph.style import load_style

app = typer.Typer(add_completion=False, no_args_is_help=True, help="Draw diagrams from infrastructure code.")

SUFFIX_FORMATS = {".svg": "svg", ".mmd": "mermaid", ".mermaid": "mermaid", ".dot": "dot", ".gv": "dot", ".json": "json"}

PATH = typer.Argument(..., exists=True, help="File or directory to read")
GROUP_BY = typer.Option(None, "--group-by", help="folder, type, provider, scope, or tag:KEY")
STYLE = typer.Option(None, "--style", help="YAML style file")
OUTPUT = typer.Option(None, "--output", "-o", help="Write to this file")
CONFIG = typer.Option(None, "--config", "-c", help="Settings file; defaults to the nearest .infradiagram.yml")
NO_CONFIG = typer.Option(False, "--no-config", help="Ignore any .infradiagram.yml")
VIEW = typer.Option(None, "--view", "-v", help="resources or services")
DIRECTION = typer.Option(None, "--direction", "-d", help="LR, RL, TB, or BT")


def _run(
    path: Path,
    fmt: str,
    group_by: str | None,
    style: Path | None,
    output: Path | None,
    config_path: Path | None,
    no_config: bool,
    direction: str | None,
    view: str | None = None,
    focus_on: str | None = None,
    scope: str = "both",
    depth: int | None = None,
) -> None:
    try:
        found = None if no_config else config_path or find_config(path)
        config = read_config(found) if found else Config()
        files = read_path(path, config)
        if output:
            target = output.resolve()
            root = path.resolve()
            if root.is_dir() and target.is_relative_to(root):
                files.pop(target.relative_to(root).as_posix(), None)
        parsed_style = load_style(style.read_text(encoding="utf-8")) if style else None
        graph = build_graph(files, style=parsed_style, group_by=group_by, config=config)
        lens = view or config.view
        if lens not in VIEWS:
            raise ValueError("view must be resources or services")
        if lens == "services":
            graph = service_view(graph)
        if focus_on:
            graph = subgraph(graph, find_node(graph, focus_on).id, scope, depth)
        text = render(graph, fmt, (direction or config.direction).upper())
    except (ProjectError, ValueError, OSError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc

    for warning in graph.warnings:
        typer.echo(f"warning: {warning}", err=True)

    if output:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(text, encoding="utf-8")
    else:
        typer.echo(text, nl=False)


@app.command("draw")
def draw_cmd(
    path: Path = PATH,
    output: Path | None = OUTPUT,
    fmt: str | None = typer.Option(None, "--format", "-f", help="svg, mermaid, dot, or json; defaults to the output extension"),
    group_by: str | None = GROUP_BY,
    direction: str | None = DIRECTION,
    view: str | None = VIEW,
    focus_on: str | None = typer.Option(None, "--focus", help="Only draw this resource and what it connects to"),
    scope: str = typer.Option("both", "--scope", help="dependencies, dependents, or both"),
    depth: int | None = typer.Option(None, "--depth", min=1, help="How many hops to follow from --focus"),
    config: Path | None = CONFIG,
    no_config: bool = NO_CONFIG,
    style: Path | None = STYLE,
) -> None:
    """Draw a diagram locally. Writes SVG unless another format is chosen."""
    chosen = fmt or "svg"
    if not fmt and output:
        chosen = SUFFIX_FORMATS.get(output.suffix.lower())
        if not chosen:
            typer.echo(f"cannot tell the format of {output.name}; use .svg, .mmd, .dot, .json, or --format", err=True)
            raise typer.Exit(code=1)
    _run(path, chosen, group_by, style, output, config, no_config, direction, view, focus_on, scope, depth)


@app.command("render")
def render_cmd(
    path: Path = PATH,
    fmt: str = typer.Option("mermaid", "--format", "-f", help="mermaid, dot, json, or svg"),
    group_by: str | None = GROUP_BY,
    style: Path | None = STYLE,
    output: Path | None = OUTPUT,
    direction: str | None = DIRECTION,
    view: str | None = VIEW,
    config: Path | None = CONFIG,
    no_config: bool = NO_CONFIG,
) -> None:
    """Print a diagram as Mermaid, DOT, JSON, or SVG."""
    _run(path, fmt, group_by, style, output, config, no_config, direction, view)


def _graph_or_empty(files: dict[str, str], config: Config, group_by: str | None) -> Graph:
    try:
        return build_graph(files, group_by=group_by, config=config)
    except ProjectError:
        return Graph(title=config.title)


def _redact_diff(diff: Diff, config: Config) -> None:
    if not config.redact_tags and not config.redact_patterns:
        return
    before = [n.id for n in diff.graph.nodes]
    redact_graph(diff.graph, config)
    ids = dict(zip(before, (n.id for n in diff.graph.nodes)))
    labels = {n.id: n.label() for n in diff.graph.nodes}
    sources = {n.id: n.source for n in diff.graph.nodes}

    def mask(text: str | None) -> str | None:
        if text is None:
            return None
        for pattern in config.redact_patterns:
            text = pattern.sub(MASK, text)
        return text

    for node in diff.nodes:
        node.id = ids[node.id]
        node.label = labels[node.id]
        node.source = sources[node.id]
        for change in node.changes:
            parts = change.path.split(".")
            keys = [".".join(parts[i:]) for i in range(len(parts))]
            secret = any(fnmatch.fnmatchcase(key, rule) for key in keys for rule in config.redact_tags)
            change.path = mask(change.path) or ""
            change.before = MASK if secret and change.before is not None else mask(change.before)
            change.after = MASK if secret and change.after is not None else mask(change.after)
    for edge in diff.edges:
        edge.source, edge.target = ids[edge.source], ids[edge.target]


@app.command("diff")
def diff_cmd(
    path: Path = PATH,
    base: str | None = typer.Option(None, "--base", "-b", help="Git ref to compare against"),
    against: Path | None = typer.Option(None, "--against", exists=True, help="Another file or directory to compare against"),
    output: Path | None = typer.Option(None, "--output", "-o", help="Write the diff diagram to this file"),
    fmt: str | None = typer.Option(None, "--format", "-f", help="markdown, json, svg, mermaid, or dot"),
    summary: Path | None = typer.Option(None, "--summary", help="Also write a Markdown summary here"),
    full: bool = typer.Option(False, "--full", help="Draw unchanged resources too"),
    group_by: str | None = GROUP_BY,
    direction: str | None = DIRECTION,
    config: Path | None = CONFIG,
    no_config: bool = NO_CONFIG,
) -> None:
    """Show what changed between two versions of your infrastructure."""
    if bool(base) == bool(against):
        typer.echo("pass either --base REF or --against PATH", err=True)
        raise typer.Exit(code=1)
    chosen = fmt or (SUFFIX_FORMATS.get(output.suffix.lower(), "markdown") if output else "markdown")
    try:
        found = None if no_config else config or find_config(path)
        settings = read_config(found) if found else Config()
        plain = replace(settings, redact_tags=[], redact_patterns=[])
        head_files = read_path(path, settings)
        if base:
            with checkout(path, base) as old:
                base_files = _read_base(old, path, settings)
        else:
            base_files = read_path(against, settings)
        diff = diff_graphs(_graph_or_empty(base_files, plain, group_by), _graph_or_empty(head_files, plain, group_by))
        _redact_diff(diff, settings)
        diagram = diff.graph if full else focus(diff)
        way = (direction or settings.direction).upper()
        if chosen == "markdown":
            text = to_markdown(diff, diagram, way)
        elif chosen == "json":
            text = to_diff_json(diff)
        elif diagram.nodes:
            text = render(diagram, chosen, way)
        else:
            text = ""
        if summary:
            summary.parent.mkdir(parents=True, exist_ok=True)
            summary.write_text(to_markdown(diff, diagram, way), encoding="utf-8")
    except (ProjectError, ValueError, OSError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=1) from exc

    if output:
        if text:
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_text(text, encoding="utf-8")
        else:
            typer.echo("No infrastructure changes.", err=True)
    else:
        typer.echo(text, nl=False)


def _read_base(old: Path, current: Path, settings: Config) -> dict[str, str]:
    if not old.exists():
        return {}
    if not settings.path:
        return read_path(old, settings)
    # Apply ignore rules relative to where the config file would sit in the base copy.
    current, old = current.resolve(), old.resolve()
    base_dir = settings.path.parent
    if current.is_relative_to(base_dir):
        depth = len(current.relative_to(base_dir).parts)
        anchor = old.parents[depth - 1] if depth else old
        return read_path(old, replace(settings, path=anchor / settings.path.name))
    return read_path(old, replace(settings, path=None))


@app.command("check")
def check_cmd(
    path: Path = PATH,
    fmt: str = typer.Option("text", "--format", "-f", help="text, json, or sarif"),
    fail_on: str | None = typer.Option(None, "--fail-on", help="info, warning, error, or never"),
    output: Path | None = OUTPUT,
    config: Path | None = CONFIG,
    no_config: bool = NO_CONFIG,
) -> None:
    """Check infrastructure for common security and reliability problems."""
    try:
        found = None if no_config else config or find_config(path)
        settings = read_config(found) if found else Config()
        threshold = fail_on or settings.fail_on
        if threshold not in (*checks.SEVERITIES, "never"):
            raise ValueError("fail-on must be info, warning, error, or never")
        if fmt not in ("text", "json", "sarif"):
            raise ValueError("format must be text, json, or sarif")
        graph = build_graph(read_path(path, settings), config=settings)
        findings = checks.run_checks(graph, settings.disable_checks)
    except (ProjectError, ValueError, OSError) as exc:
        typer.echo(str(exc), err=True)
        raise typer.Exit(code=2) from exc

    for finding in findings:
        for pattern in settings.redact_patterns:
            finding.message = pattern.sub(MASK, finding.message)

    if fmt == "sarif":
        root = path.resolve()
        cwd = Path.cwd().resolve()
        prefix = f"{root.relative_to(cwd).as_posix()}/" if root.is_dir() and root != cwd and root.is_relative_to(cwd) else ""
        text = checks.to_sarif(findings, prefix)
    elif fmt == "json":
        text = checks.to_json(findings)
    else:
        text = checks.to_text(findings)

    if output:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(text, encoding="utf-8")
    else:
        typer.echo(text, nl=False)
    if threshold != "never" and any(checks.at_least(f.severity, threshold) for f in findings):
        raise typer.Exit(code=1)


@app.command("serve")
def serve_cmd(
    host: str = typer.Option("127.0.0.1", "--host"),
    port: int = typer.Option(43147, "--port"),
) -> None:
    import uvicorn

    uvicorn.run("infragraph.web:app", host=host, port=port, reload=False)
