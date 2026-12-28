"""Collapse raw resources into a map of services."""

from __future__ import annotations

import re

from infragraph.model import Graph, Node

APP_LABELS = ("app.kubernetes.io/name", "app.kubernetes.io/instance", "app", "k8s-app", "application")
OWNER_LABELS = ("team", "owner", "app.kubernetes.io/part-of", "squad", "Team", "Owner")
WORKLOADS = {"Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Pod", "Job", "CronJob", "Rollout"}
ATTACHED = {
    "Service", "HTTPRoute", "GRPCRoute", "Ingress", "IngressRoute", "Middleware", "ScaledObject", "ScaledJob",
    "HorizontalPodAutoscaler", "ConfigMap", "Secret", "PersistentVolumeClaim", "PodDisruptionBudget",
    "NetworkPolicy", "ServiceMonitor", "PodMonitor", "TriggerAuthentication",
}
ENTRY = {"Gateway", "Ingress", "IngressRoute", "HTTPRoute", "GRPCRoute"}
BOILERPLATE = {
    "ServiceAccount", "Role", "RoleBinding", "ClusterRole", "ClusterRoleBinding", "ReferenceGrant",
    "Namespace", "LimitRange", "ResourceQuota", "CustomResourceDefinition", "PriorityClass",
}
IAC_BOILERPLATE = (
    "iam_role_policy", "iam_policy_attachment", "iam_instance_profile", "security_group_rule", "route_table_association",
    "network_acl", "log_group", "lb_listener", "lb_target_group_attachment", "lambda_permission", "s3_bucket_",
    "aws::iam::policy", "aws::ec2::securitygroupingress", "aws::ec2::securitygroupegress", "aws::lambda::permission",
    "aws::logs::loggroup", "aws::ec2::subnetroutetableassociation",
)
HOST = re.compile(r"(?:^|//|@)([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)(?:\.[a-z0-9-]+)*(?::\d+|/|$)")


def _label(node: Node, keys: tuple[str, ...]) -> str | None:
    return next((node.tags[k] for k in keys if node.tags.get(k)), None)


def _strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)


def _hosts(node: Node) -> set[str]:
    body = node.body
    if node.type == "ConfigMap":
        sources = [body.get("data")]
    else:
        spec = body.get("spec") if isinstance(body.get("spec"), dict) else {}
        template = spec.get("template") if isinstance(spec.get("template"), dict) else spec
        pod = template.get("spec") if isinstance(template.get("spec"), dict) else spec
        sources = [c.get("env") for c in pod.get("containers") or [] if isinstance(c, dict)]
    found: set[str] = set()
    for text in _strings(sources):
        if not any(mark in text for mark in ("://", ":", ".svc")):
            continue
        for match in HOST.finditer(text.strip()):
            found.add(match.group(1))
    return found


def _is_iac_noise(node: Node) -> bool:
    lower = node.type.lower()
    return lower.startswith("data.") or any(word in lower for word in IAC_BOILERPLATE)


def service_view(graph: Graph) -> Graph:
    nodes = {n.id: n for n in graph.nodes}
    neighbors: dict[str, list[str]] = {i: [] for i in nodes}
    for e in graph.edges:
        if e.source in nodes and e.target in nodes:
            neighbors[e.source].append(e.target)
            neighbors[e.target].append(e.source)

    owner: dict[str, str] = {}
    by_app: dict[str, str] = {}
    for n in graph.nodes:
        if n.provider == "kubernetes" and n.type in WORKLOADS:
            app = _label(n, APP_LABELS) or n.name
            key = by_app.setdefault(app, f"service:{app}")
            owner[n.id] = key

    apps = sorted(by_app, key=len, reverse=True)
    for n in graph.nodes:
        if n.id in owner or n.provider != "kubernetes" or n.type not in ATTACHED:
            continue
        app = _label(n, APP_LABELS)
        if app in by_app:
            owner[n.id] = by_app[app]
            continue
        linked = {owner[o] for o in neighbors[n.id] if o in owner and nodes[o].type in WORKLOADS}
        if len(linked) == 1:
            owner[n.id] = linked.pop()
        elif not linked:
            match = next((a for a in apps if n.name == a or n.name.startswith(f"{a}-")), None)
            if match:
                owner[n.id] = by_app[match]
    # Routes usually reach a workload through its Service.
    for n in graph.nodes:
        if n.id in owner or n.provider != "kubernetes" or n.type not in ATTACHED:
            continue
        linked = {owner[o] for o in neighbors[n.id] if o in owner}
        if len(linked) == 1:
            owner[n.id] = linked.pop()

    view = Graph(title=graph.title, warnings=list(graph.warnings))
    members: dict[str, list[Node]] = {}
    for n in graph.nodes:
        if n.id in owner:
            members.setdefault(owner[n.id], []).append(n)
            continue
        if n.provider == "kubernetes" and n.type in BOILERPLATE:
            continue
        if n.provider != "kubernetes" and _is_iac_noise(n):
            continue
        owner[n.id] = n.id
        view.add_node(Node(n.id, n.type, n.name, n.provider, n.source, n.group, dict(n.tags), n.body, n.status))

    for key, group in members.items():
        lead = next(n for n in group if n.type in WORKLOADS)
        tags = {}
        for n in reversed(group):
            tags.update(n.tags)
        tags.update(lead.tags)
        statuses = {n.status for n in group}
        status = statuses.pop() if len(statuses) == 1 else "modified"
        view.add_node(Node(
            key, "service", key.removeprefix("service:"), "service", lead.source, lead.group, tags,
            {"members": [n.label() for n in group], "lead": lead.id, "ids": [n.id for n in group]}, status,
        ))

    for e in graph.edges:
        a, b = owner.get(e.source), owner.get(e.target)
        if a and b and a != b:
            if nodes[e.target].type in ENTRY and a.startswith("service:"):
                a, b = b, a
            view.add_edge(a, b, e.kind)

    services = {n.name: owner[n.id] for n in graph.nodes if n.provider == "kubernetes" and n.type == "Service" and n.id in owner}
    for n in graph.nodes:
        if n.provider != "kubernetes" or n.id not in owner or not (n.type in WORKLOADS or n.type == "ConfigMap"):
            continue
        for host in sorted(_hosts(n)):
            target = services.get(host)
            if target and target != owner[n.id]:
                view.add_edge(owner[n.id], target, "traffic")

    view.nodes.sort(key=lambda n: (n.source, n.id))
    view.edges.sort(key=lambda e: (e.source, e.target, e.kind))
    return view


def owner_of(node: Node) -> str | None:
    return _label(node, OWNER_LABELS)
