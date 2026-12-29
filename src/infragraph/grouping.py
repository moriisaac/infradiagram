from __future__ import annotations

import re
from pathlib import PurePosixPath

from infragraph.model import Graph, Node

CATEGORIES = (
    ("Scaling", ("scaledobject", "scaledjob", "autoscaler", "autoscaling", "triggerauthentication")),
    ("Security", ("security", "iam", "role", "policy", "secret", "kms", "firewall", "acl", "certificate", "waf", "serviceaccount")),
    ("Network", ("vpc", "subnet", "network", "route", "gateway", "load_balancer", "lb", "elb", "service", "ingress", "dns", "cdn", "cloudfront", "endpoint", "eip", "middleware", "referencegrant")),
    ("Database", ("db", "rds", "dynamo", "sql", "database", "redis", "cache", "mongo")),
    ("Storage", ("s3", "bucket", "storage", "volume", "disk", "efs", "ebs", "persistent", "blob")),
    ("Compute", ("instance", "lambda", "function", "ecs", "eks", "cluster", "deployment", "pod", "statefulset", "daemonset", "job", "vm", "compute", "container", "autoscaling")),
    ("Config", ("configmap", "config", "parameter", "namespace", "hpa", "autoscaler")),
    ("Messaging", ("sqs", "sns", "queue", "topic", "kinesis", "event", "kafka")),
)

REGION = re.compile(r"""["']?region["']?\s*[:=]\s*["']?([a-z]{2}(?:-[a-z]+)+-\d|[a-z]+-[a-z]+\d|[a-z]+(?:east|west|north|south|central)\d?)["']?""")


def category_for(resource_type: str) -> str:
    if resource_type == "service":
        return "Compute"
    lower = resource_type.lower()
    for name, needles in CATEGORIES:
        if any(needle in lower for needle in needles):
            return name
    return "Other"


def _region(text: str) -> str | None:
    found = REGION.search(text)
    return found.group(1) if found else None


def scopes_for(nodes: list[Node], files: dict[str, str] | None = None) -> dict[str, str]:
    regions = {path: region for path, text in (files or {}).items() if (region := _region(text))}
    fallback = next(iter(regions.values()), "default")
    scopes = {}
    for node in nodes:
        if node.provider in ("kubernetes", "service"):
            ident = node.body.get("lead", node.id) if node.provider == "service" else node.id
            parts = ident.rsplit(":", 1)[-1].split("/")
            scopes[node.id] = f"ns: {parts[0] if len(parts) == 3 else 'default'}"
        else:
            scopes[node.id] = regions.get(node.source, fallback)
    return scopes


def apply_style(graph: Graph, hide: list[str], title: str | None) -> Graph:
    if title:
        graph.title = title
    if not hide:
        return graph
    hidden = set(hide)
    drop = {n.id for n in graph.nodes if n.type in hidden}
    graph.nodes = [n for n in graph.nodes if n.id not in drop]
    graph.edges = [e for e in graph.edges if e.source not in drop and e.target not in drop]
    return graph


def group_graph(graph: Graph, group_by: str | None, files: dict[str, str] | None = None) -> Graph:
    if not group_by:
        for node in graph.nodes:
            node.group = None
        return graph

    if group_by == "folder":
        for node in graph.nodes:
            parent = str(PurePosixPath(node.source).parent)
            node.group = "." if parent in ("", ".") else parent
        return graph

    if group_by == "type":
        for node in graph.nodes:
            node.group = category_for(node.type)
        return graph

    if group_by == "provider":
        for node in graph.nodes:
            node.group = node.provider or "unknown"
        return graph

    if group_by == "scope":
        scopes = scopes_for(graph.nodes, files)
        for node in graph.nodes:
            node.group = scopes[node.id]
        return graph

    if group_by.startswith("tag:"):
        key = group_by.split(":", 1)[1]
        if not key:
            raise ValueError("tag grouping needs a key, for example tag:Name")
        for node in graph.nodes:
            node.group = node.tags.get(key) or "untagged"
        return graph

    raise ValueError("group_by must be folder, type, provider, scope, or tag:KEY")
