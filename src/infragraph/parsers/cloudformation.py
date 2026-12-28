from __future__ import annotations

import json
import re

import yaml

from infragraph.model import Graph, Node

SUB_REF = re.compile(r"\$\{([A-Za-z0-9]+)(?:\.[^}]*)?\}")


class CfnLoader(yaml.SafeLoader):
    pass


def _cfn_tag(loader, tag_suffix, node):
    if tag_suffix == "Ref":
        key = "Ref"
    elif tag_suffix.startswith("Fn::"):
        key = tag_suffix
    else:
        key = f"Fn::{tag_suffix}"

    if isinstance(node, yaml.ScalarNode):
        value = loader.construct_scalar(node)
        if key == "Fn::GetAtt" and isinstance(value, str) and "." in value:
            value = value.split(".", 1)
    elif isinstance(node, yaml.SequenceNode):
        value = loader.construct_sequence(node)
    else:
        value = loader.construct_mapping(node)
    return {key: value}


CfnLoader.add_multi_constructor("!", _cfn_tag)


def _load(path: str, text: str):
    if path.endswith(".json"):
        return json.loads(text)
    return yaml.load(text, Loader=CfnLoader)


def looks_like_cloudformation(path: str, text: str) -> bool:
    if not path.endswith((".yaml", ".yml", ".json", ".template")):
        return False
    try:
        data = _load(path if not path.endswith(".template") else path + ".yaml", text)
    except Exception:
        # .template might be json or yaml
        try:
            data = json.loads(text)
        except Exception:
            try:
                data = yaml.load(text, Loader=CfnLoader)
            except Exception:
                return False
    return isinstance(data, dict) and isinstance(data.get("Resources"), dict)


def _tags(props: dict) -> dict[str, str]:
    tags = {}
    raw = props.get("Tags") if isinstance(props, dict) else None
    if isinstance(raw, list):
        for item in raw:
            if isinstance(item, dict) and "Key" in item and "Value" in item:
                if isinstance(item["Value"], str):
                    tags[str(item["Key"])] = item["Value"]
    return tags


def _provider(resource_type: str) -> str:
    parts = resource_type.split("::")
    if len(parts) >= 2:
        return parts[0].lower() if parts[0] != "AWS" else "aws"
    return "cloudformation"


def _collect(value, logical_ids: set[str], edges: list[tuple[str, str]]):
    if isinstance(value, dict):
        if "Ref" in value and isinstance(value["Ref"], str) and value["Ref"] in logical_ids:
            edges.append((value["Ref"], "reference"))
        getatt = value.get("Fn::GetAtt")
        if isinstance(getatt, str):
            target = getatt.split(".", 1)[0]
            if target in logical_ids:
                edges.append((target, "reference"))
        elif isinstance(getatt, list) and getatt and isinstance(getatt[0], str) and getatt[0] in logical_ids:
            edges.append((getatt[0], "reference"))
        sub = value.get("Fn::Sub")
        if isinstance(sub, str):
            for name in SUB_REF.findall(sub):
                if name in logical_ids:
                    edges.append((name, "reference"))
        elif isinstance(sub, list) and sub and isinstance(sub[0], str):
            for name in SUB_REF.findall(sub[0]):
                if name in logical_ids:
                    edges.append((name, "reference"))
        for item in value.values():
            _collect(item, logical_ids, edges)
    elif isinstance(value, list):
        for item in value:
            _collect(item, logical_ids, edges)
    elif isinstance(value, str):
        for name in SUB_REF.findall(value):
            if name in logical_ids:
                edges.append((name, "reference"))


def parse_cloudformation(files: dict[str, str], graph: Graph) -> None:
    for path, text in sorted(files.items()):
        if not looks_like_cloudformation(path, text):
            continue
        try:
            if path.endswith(".json"):
                data = json.loads(text)
            else:
                try:
                    data = yaml.load(text, Loader=CfnLoader)
                except Exception:
                    data = json.loads(text)
        except Exception as exc:
            graph.warn(f"could not parse {path}: {exc}")
            continue

        resources = data.get("Resources") or {}
        logical_ids = set(resources)
        prefix = ""
        # Keep ids unique when more than one template defines the same logical id.
        existing = graph.node_ids()

        for logical_id, body in resources.items():
            if not isinstance(body, dict):
                graph.warn(f"{path}: resource {logical_id} is not a mapping")
                continue
            rtype = str(body.get("Type") or "AWS::CloudFormation::Unknown")
            node_id = logical_id if logical_id not in existing else f"{path}:{logical_id}"
            if logical_id in existing:
                prefix = path + ":"
                node_id = f"{path}:{logical_id}"
            props = body.get("Properties") if isinstance(body.get("Properties"), dict) else {}
            graph.add_node(
                Node(
                    id=node_id,
                    type=rtype,
                    name=str(logical_id),
                    provider=_provider(rtype),
                    source=path,
                    tags=_tags(props),
                )
            )

        id_map = {}
        for logical_id in logical_ids:
            candidate = logical_id if f"{path}:{logical_id}" not in graph.node_ids() or logical_id in graph.node_ids() else f"{path}:{logical_id}"
            if logical_id in graph.node_ids():
                id_map[logical_id] = logical_id
            else:
                id_map[logical_id] = f"{path}:{logical_id}"

        for logical_id, body in resources.items():
            if not isinstance(body, dict):
                continue
            source = id_map.get(logical_id, logical_id)
            found: list[tuple[str, str]] = []
            _collect(body.get("Properties"), logical_ids, found)
            depends = body.get("DependsOn")
            if isinstance(depends, str):
                found.append((depends, "depends_on"))
            elif isinstance(depends, list):
                for item in depends:
                    if isinstance(item, str):
                        found.append((item, "depends_on"))
            for target, kind in found:
                if target in id_map:
                    graph.add_edge(source, id_map[target], kind)
