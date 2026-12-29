"""Built-in checks for common infrastructure problems."""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass

from infragraph.model import Graph, Node

SEVERITIES = ("info", "warning", "error")
RULES = {
    "open-ingress": ("error", "Network rule allows traffic from anywhere"),
    "public-database": ("error", "Database is publicly accessible"),
    "wildcard-iam": ("error", "IAM policy grants every action"),
    "privileged-container": ("error", "Container runs privileged"),
    "missing-limits": ("warning", "Container has no resource limits"),
    "missing-probe": ("warning", "Container has no readiness or liveness probe"),
    "latest-image": ("warning", "Container image is not pinned"),
    "unused-config": ("info", "ConfigMap or Secret is not referenced"),
    "orphan": ("info", "Resource has no connections"),
}
OPEN_CIDRS = {"0.0.0.0/0", "::/0"}
WILDCARD = re.compile(r"""["']?[Aa]ction["']?\s*[:=]\s*\[?\s*["']\*["']""")
WORKLOADS = {"Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Pod"}


@dataclass
class Finding:
    rule: str
    severity: str
    node: str
    label: str
    source: str
    message: str


def _clean(value):
    if isinstance(value, str) and len(value) >= 2 and value[0] == value[-1] == '"':
        return value[1:-1]
    return value


def _dict(value) -> dict:
    return value if isinstance(value, dict) else {}


def _list(value) -> list:
    if isinstance(value, list):
        return value
    return [] if value is None else [value]


def _text(value) -> str:
    return json.dumps(value, default=str).replace('\\"', '"')


def _open(value) -> bool:
    return any(_clean(v) in OPEN_CIDRS for v in _list(value) if isinstance(v, str))


def _terraform(node: Node):
    body = node.body
    if node.type == "aws_security_group":
        for rule in _list(body.get("ingress")):
            rule = _dict(rule)
            if _open(rule.get("cidr_blocks")) or _open(rule.get("ipv6_cidr_blocks")):
                yield "open-ingress", f"Ingress on port {rule.get('from_port', '?')} is open to the internet"
    elif node.type in ("aws_security_group_rule", "aws_vpc_security_group_ingress_rule"):
        if _clean(body.get("type", "ingress")) == "ingress" and any(_open(body.get(k)) for k in ("cidr_blocks", "cidr_ipv4", "cidr_ipv6")):
            yield "open-ingress", "Ingress rule is open to the internet"
    if node.type in ("aws_db_instance", "aws_rds_cluster_instance") and body.get("publicly_accessible") is True:
        yield "public-database", "publicly_accessible is true"
    if node.type in ("aws_iam_policy", "aws_iam_role_policy", "aws_iam_user_policy", "aws_iam_group_policy", "data.aws_iam_policy_document"):
        if WILDCARD.search(_text(body)) or any("*" in [_clean(a) for a in _list(_dict(s).get("actions"))] for s in _list(body.get("statement"))):
            yield "wildcard-iam", "Policy allows Action *"


def _cloudformation(node: Node):
    props = _dict(node.body.get("Properties"))
    if node.type == "AWS::EC2::SecurityGroup":
        for rule in _list(props.get("SecurityGroupIngress")):
            rule = _dict(rule)
            if _open(rule.get("CidrIp")) or _open(rule.get("CidrIpv6")):
                yield "open-ingress", f"Ingress on port {rule.get('FromPort', '?')} is open to the internet"
    elif node.type == "AWS::EC2::SecurityGroupIngress" and (_open(props.get("CidrIp")) or _open(props.get("CidrIpv6"))):
        yield "open-ingress", "Ingress rule is open to the internet"
    if node.type == "AWS::RDS::DBInstance" and str(props.get("PubliclyAccessible")).lower() == "true":
        yield "public-database", "PubliclyAccessible is true"
    if node.type.startswith("AWS::IAM::"):
        for statement in _statements(props):
            if statement.get("Effect", "Allow") == "Allow" and "*" in _list(statement.get("Action")):
                yield "wildcard-iam", "Policy allows Action *"
                break


def _statements(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if key == "Statement":
                yield from (s for s in _list(item) if isinstance(s, dict))
            elif key != "AssumeRolePolicyDocument":
                yield from _statements(item)
    elif isinstance(value, list):
        for item in value:
            yield from _statements(item)


def _kubernetes(node: Node):
    if node.type not in WORKLOADS:
        return
    spec = _dict(node.body.get("spec"))
    pod = spec if node.type == "Pod" else _dict(_dict(spec.get("template")).get("spec"))
    for container in _list(pod.get("containers")):
        container = _dict(container)
        name = container.get("name", "container")
        if _dict(container.get("securityContext")).get("privileged") is True:
            yield "privileged-container", f"Container {name} is privileged"
        if not _dict(container.get("resources")).get("limits"):
            yield "missing-limits", f"Container {name} has no resource limits"
        if not (container.get("readinessProbe") or container.get("livenessProbe")):
            yield "missing-probe", f"Container {name} has no readiness or liveness probe"
        image = str(container.get("image") or "")
        tag = image.rsplit("/", 1)[-1]
        if image and "@" not in image and (":" not in tag or tag.endswith(":latest")):
            yield "latest-image", f"Image {image} is not pinned"


def run_checks(graph: Graph, disabled: list[str] | tuple[str, ...] = ()) -> list[Finding]:
    incoming = {e.target for e in graph.edges}
    linked = incoming | {e.source for e in graph.edges}
    findings: list[Finding] = []

    def add(node: Node, rule: str, message: str) -> None:
        if rule not in disabled:
            findings.append(Finding(rule, RULES[rule][0], node.id, node.label(), node.source, message))

    for node in graph.nodes:
        if node.provider == "kubernetes":
            results = _kubernetes(node)
        elif "::" in node.type:
            results = _cloudformation(node)
        else:
            results = _terraform(node)
        for rule, message in results:
            add(node, rule, message)
        if node.provider == "kubernetes" and node.type in ("ConfigMap", "Secret") and node.id not in incoming:
            add(node, "unused-config", f"No resource references this {node.type}")
        elif len(graph.nodes) > 1 and node.id not in linked:
            add(node, "orphan", "This resource has no connections")
    order = {s: i for i, s in enumerate(reversed(SEVERITIES))}
    findings.sort(key=lambda f: (order[f.severity], f.source, f.node, f.rule))
    return findings


def at_least(severity: str, threshold: str) -> bool:
    return SEVERITIES.index(severity) >= SEVERITIES.index(threshold)


def to_text(findings: list[Finding]) -> str:
    if not findings:
        return "No problems found.\n"
    lines = [f"{f.severity:<7} {f.source}: {f.label}: {f.message} [{f.rule}]" for f in findings]
    counts = ", ".join(f"{n} {s}" for s in reversed(SEVERITIES) if (n := sum(f.severity == s for f in findings)))
    return "\n".join(lines) + f"\n\n{counts}\n"


def to_json(findings: list[Finding]) -> str:
    return json.dumps([asdict(f) for f in findings], indent=2) + "\n"


def to_sarif(findings: list[Finding], prefix: str = "") -> str:
    levels = {"error": "error", "warning": "warning", "info": "note"}
    rules = [{"id": rule, "shortDescription": {"text": text}, "defaultConfiguration": {"level": levels[sev]}} for rule, (sev, text) in RULES.items()]
    results = [
        {
            "ruleId": f.rule,
            "level": levels[f.severity],
            "message": {"text": f"{f.label}: {f.message}"},
            "locations": [{"physicalLocation": {"artifactLocation": {"uri": f"{prefix}{f.source}"}}}],
        }
        for f in findings
    ]
    return json.dumps({
        "$schema": "https://json.schemastore.org/sarif-2.1.0.json",
        "version": "2.1.0",
        "runs": [{"tool": {"driver": {"name": "infradiagram", "informationUri": "https://github.com/moriisaac/infradiagram", "rules": rules}}, "results": results}],
    }, indent=2) + "\n"
