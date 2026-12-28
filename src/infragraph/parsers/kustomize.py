from __future__ import annotations

from pathlib import PurePosixPath

import yaml

from infragraph.model import Graph, Node

KUSTOMIZE_NAMES = {"kustomization.yaml", "kustomization.yml", "Kustomization"}
LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


def _load_docs(text: str) -> list[dict]:
    docs = []
    for doc in yaml.load_all(text, Loader=LOADER):
        if isinstance(doc, dict):
            docs.append(doc)
    return docs


def _is_kustomization(path: str) -> bool:
    return PurePosixPath(path).name in KUSTOMIZE_NAMES


def _join(base: str, rel: str) -> str:
    base_dir = str(PurePosixPath(base).parent)
    if base_dir in ("", "."):
        joined = PurePosixPath(rel)
    else:
        joined = PurePosixPath(base_dir) / rel
    parts = []
    for part in joined.parts:
        if part in ("", "."):
            continue
        if part == "..":
            if parts:
                parts.pop()
            continue
        parts.append(part)
    return "/".join(parts)


def _node_id(doc: dict) -> str | None:
    kind = doc.get("kind")
    meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
    name = meta.get("name")
    if not kind or not name:
        return None
    namespace = meta.get("namespace")
    if namespace:
        return f"{namespace}/{kind}/{name}"
    return f"{kind}/{name}"


def _namespace(doc: dict) -> str:
    meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
    return str(meta.get("namespace") or "default")


def _labels(doc: dict) -> dict:
    spec = doc.get("spec") if isinstance(doc.get("spec"), dict) else {}
    template = spec.get("template") if isinstance(spec.get("template"), dict) else {}
    meta = template.get("metadata") if isinstance(template.get("metadata"), dict) else {}
    labels = meta.get("labels")
    if isinstance(labels, dict):
        return labels
    own = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
    labels = own.get("labels")
    return labels if isinstance(labels, dict) else {}


def _selector_matches(selector: dict, labels: dict) -> bool:
    if not selector:
        return False
    return all(labels.get(k) == v for k, v in selector.items())


def _walk(value, refs: list[tuple[str, str]]):
    if isinstance(value, dict):
        if "configMap" in value and isinstance(value["configMap"], dict) and value["configMap"].get("name"):
            refs.append(("ConfigMap", str(value["configMap"]["name"])))
        if "secret" in value and isinstance(value["secret"], dict) and value["secret"].get("secretName"):
            refs.append(("Secret", str(value["secret"]["secretName"])))
        if "configMapKeyRef" in value and isinstance(value["configMapKeyRef"], dict) and value["configMapKeyRef"].get("name"):
            refs.append(("ConfigMap", str(value["configMapKeyRef"]["name"])))
        if "secretKeyRef" in value and isinstance(value["secretKeyRef"], dict) and value["secretKeyRef"].get("name"):
            refs.append(("Secret", str(value["secretKeyRef"]["name"])))
        if "configMapRef" in value and isinstance(value["configMapRef"], dict) and value["configMapRef"].get("name"):
            refs.append(("ConfigMap", str(value["configMapRef"]["name"])))
        if "secretRef" in value and isinstance(value["secretRef"], dict) and value["secretRef"].get("name"):
            refs.append(("Secret", str(value["secretRef"]["name"])))
        for item in value.values():
            _walk(item, refs)
    elif isinstance(value, list):
        for item in value:
            _walk(item, refs)


def _dict(value) -> dict:
    return value if isinstance(value, dict) else {}


def _list(value) -> list:
    return value if isinstance(value, list) else []


def _pod_spec(doc: dict) -> dict:
    spec = _dict(doc.get("spec"))
    if doc.get("kind") == "Pod":
        return spec
    if doc.get("kind") == "CronJob":
        spec = _dict(_dict(spec.get("jobTemplate")).get("spec"))
    return _dict(_dict(spec.get("template")).get("spec"))


def _links(doc: dict) -> list[tuple[str, str, str]]:
    """Return (kind, name, relationship) for resources this manifest points at."""
    kind = str(doc.get("kind"))
    spec = _dict(doc.get("spec"))
    links: list[tuple[str, str, str]] = []

    def add(target_kind, name, relation):
        if isinstance(name, str) and name:
            links.append((str(target_kind), name, relation))

    if kind in {"HTTPRoute", "GRPCRoute", "TCPRoute", "TLSRoute", "UDPRoute"}:
        for parent in _list(spec.get("parentRefs")):
            parent = _dict(parent)
            add(parent.get("kind") or "Gateway", parent.get("name"), "traffic")
        for rule in _list(spec.get("rules")):
            rule = _dict(rule)
            refs = list(_list(rule.get("filters")))
            for backend in _list(rule.get("backendRefs")):
                backend = _dict(backend)
                add(backend.get("kind") or "Service", backend.get("name"), "traffic")
                refs.extend(_list(backend.get("filters")))
            for item in refs:
                ref = _dict(_dict(item).get("extensionRef"))
                if ref.get("kind"):
                    add(ref["kind"], ref.get("name"), "traffic")
    elif kind == "Ingress":
        backends = [_dict(spec.get("defaultBackend"))]
        for rule in _list(spec.get("rules")):
            for path in _list(_dict(_dict(rule).get("http")).get("paths")):
                backends.append(_dict(_dict(path).get("backend")))
        for backend in backends:
            add("Service", _dict(backend.get("service")).get("name") or backend.get("serviceName"), "traffic")
    elif kind == "IngressRoute":
        for route in _list(spec.get("routes")):
            route = _dict(route)
            for service in _list(route.get("services")):
                add("Service", _dict(service).get("name"), "traffic")
            for middleware in _list(route.get("middlewares")):
                add("Middleware", _dict(middleware).get("name"), "traffic")
    elif kind in {"ScaledObject", "HorizontalPodAutoscaler"}:
        ref = _dict(spec.get("scaleTargetRef"))
        add(ref.get("kind") or "Deployment", ref.get("name"), "scaling")
        for trigger in _list(spec.get("triggers")):
            auth = _dict(_dict(trigger).get("authenticationRef"))
            add(auth.get("kind") or "TriggerAuthentication", auth.get("name"), "scaling")
    elif kind in {"RoleBinding", "ClusterRoleBinding"}:
        role = _dict(doc.get("roleRef"))
        add(role.get("kind") or "Role", role.get("name"), "identity")
        for subject in _list(doc.get("subjects")):
            subject = _dict(subject)
            if subject.get("kind") == "ServiceAccount":
                add("ServiceAccount", subject.get("name"), "identity")
    elif kind == "ReferenceGrant":
        for target in _list(spec.get("to")):
            target = _dict(target)
            if target.get("kind"):
                add(target["kind"], target.get("name"), "traffic")

    pod = _pod_spec(doc)
    add("ServiceAccount", pod.get("serviceAccountName") or pod.get("serviceAccount"), "identity")
    for volume in _list(pod.get("volumes")):
        claim = _dict(_dict(volume).get("persistentVolumeClaim"))
        add("PersistentVolumeClaim", claim.get("claimName"), "reference")
    return links


def _resolve(files: dict[str, str], path: str, basename_fallback: bool = True) -> str | None:
    if path in files:
        return path
    if not basename_fallback:
        return None
    # A flat upload can drop directories. Only fall back when the basename is unique
    # and the requested path is not a nested lookup.
    if "/" in path:
        return None
    name = PurePosixPath(path).name
    matches = [p for p in files if PurePosixPath(p).name == name]
    if len(matches) == 1:
        return matches[0]
    return None


def _merge(base: dict, patch: dict) -> dict:
    out = dict(base)
    for key, value in patch.items():
        if key in out and isinstance(out[key], dict) and isinstance(value, dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = value
    return out


def kustomize_references(files: dict[str, str]) -> set[str]:
    found: set[str] = set()
    for path, text in files.items():
        if not _is_kustomization(path):
            continue
        try:
            docs = _load_docs(text)
        except Exception:
            continue
        spec = docs[0] if docs else {}
        for key in ("resources", "bases", "patchesStrategicMerge", "patches"):
            entries = spec.get(key)
            for entry in entries if isinstance(entries, list) else []:
                target = entry.get("path") if isinstance(entry, dict) else entry
                if isinstance(target, str):
                    joined = _join(path, target)
                    found.update((joined, f"{joined}.yaml", f"{joined}.yml"))
    return found


def parse_kustomize(files: dict[str, str], graph: Graph) -> set[str]:
    """Parse kustomizations and any leftover Kubernetes manifests. Returns consumed paths."""
    consumed: set[str] = set()
    objects: dict[str, dict] = {}
    sources: dict[str, str] = {}

    kustomizations = [p for p in files if _is_kustomization(p)]
    referenced_dirs = set()

    def load_kustomization(path: str, stack: set[str]) -> None:
        if path in stack:
            graph.warn(f"kustomize cycle at {path}")
            return
        resolved = _resolve(files, path, basename_fallback=False) or _resolve(files, path)
        if not resolved:
            graph.warn(f"missing kustomization {path}")
            return
        if resolved in stack:
            graph.warn(f"kustomize cycle at {resolved}")
            return
        consumed.add(resolved)
        try:
            docs = _load_docs(files[resolved])
        except Exception as exc:
            graph.warn(f"could not parse {resolved}: {exc}")
            return
        if not docs:
            return
        spec = docs[0]
        stack = set(stack)
        stack.add(resolved)

        entries = []
        for key in ("resources", "bases"):
            value = spec.get(key) or []
            if isinstance(value, list):
                entries.extend(str(x) for x in value)

        for entry in entries:
            target = _join(resolved, entry)
            # directory resource
            nested = None
            for name in KUSTOMIZE_NAMES:
                candidate = f"{target}/{name}" if target else name
                if _resolve(files, candidate, basename_fallback=False):
                    nested = candidate
                    break
            if nested:
                referenced_dirs.add(str(PurePosixPath(nested).parent))
                load_kustomization(nested, stack)
                continue
            file_path = _resolve(files, target)
            if not file_path and not target.endswith((".yaml", ".yml", ".json")):
                for ext in (".yaml", ".yml"):
                    file_path = _resolve(files, target + ext)
                    if file_path:
                        break
            if not file_path:
                graph.warn(f"{resolved}: resource {entry} was not found")
                continue
            consumed.add(file_path)
            try:
                for doc in _load_docs(files[file_path]):
                    node_id = _node_id(doc)
                    if not node_id:
                        continue
                    objects[node_id] = doc
                    sources[node_id] = file_path
            except Exception as exc:
                graph.warn(f"could not parse {file_path}: {exc}")

        patches = []
        for key in ("patchesStrategicMerge", "patches"):
            value = spec.get(key) or []
            if isinstance(value, list):
                patches.extend(value)
        for patch in patches:
            patch_text = None
            patch_path = None
            if isinstance(patch, str):
                patch_path = _resolve(files, _join(resolved, patch))
                if patch_path:
                    consumed.add(patch_path)
                    patch_text = files[patch_path]
            elif isinstance(patch, dict):
                if patch.get("path"):
                    patch_path = _resolve(files, _join(resolved, str(patch["path"])))
                    if patch_path:
                        consumed.add(patch_path)
                        patch_text = files[patch_path]
                elif patch.get("patch"):
                    patch_text = str(patch["patch"])
            if not patch_text:
                graph.warn(f"{resolved}: could not apply a patch")
                continue
            try:
                patch_docs = _load_docs(patch_text)
            except Exception as exc:
                graph.warn(f"could not parse patch in {resolved}: {exc}")
                continue
            applied = False
            for patch_doc in patch_docs:
                patch_id = _node_id(patch_doc)
                target_id = None
                if patch_id and patch_id in objects:
                    target_id = patch_id
                elif isinstance(patch, dict) and isinstance(patch.get("target"), dict):
                    target = patch["target"]
                    kind = target.get("kind")
                    name = target.get("name")
                    if kind and name:
                        for existing in objects:
                            if existing.endswith(f"{kind}/{name}") or existing == f"{kind}/{name}":
                                target_id = existing
                                break
                if target_id:
                    objects[target_id] = _merge(objects[target_id], patch_doc)
                    applied = True
            if not applied:
                graph.warn(f"{resolved}: patch did not match a resource; showing the base objects")

    # Top-level kustomizations are those not only reached as nested resources.
    # Load every kustomization that is not nested under another loaded one.
    nested_paths = set()
    for path in kustomizations:
        try:
            docs = _load_docs(files[path])
        except Exception:
            continue
        if not docs:
            continue
        for key in ("resources", "bases"):
            entries = docs[0].get(key)
            for entry in entries if isinstance(entries, list) else []:
                target = _join(path, str(entry))
                for name in KUSTOMIZE_NAMES:
                    nested_paths.add(f"{target}/{name}" if target else name)

    roots = [p for p in kustomizations if p not in nested_paths]
    if not roots:
        roots = kustomizations
    for path in sorted(roots):
        load_kustomization(path, set())

    # Standalone Kubernetes manifests that no kustomization listed.
    for path, text in files.items():
        if path in consumed or _is_kustomization(path):
            continue
        if not path.endswith((".yaml", ".yml")) or "apiVersion" not in text or "kind" not in text:
            continue
        try:
            docs = _load_docs(text)
        except Exception:
            continue
        if not docs or "kind" not in docs[0] or "apiVersion" not in docs[0]:
            continue
        if "Resources" in docs[0]:
            continue
        for doc in docs:
            node_id = _node_id(doc)
            if node_id:
                if node_id in objects and sources.get(node_id) != path:
                    node_id = f"{path}:{node_id}"
                objects[node_id] = doc
                sources[node_id] = path
                consumed.add(path)

    for node_id, doc in objects.items():
        meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
        labels = meta.get("labels") if isinstance(meta.get("labels"), dict) else {}
        tags = {str(k): str(v) for k, v in {**_labels(doc), **labels}.items()}
        graph.add_node(
            Node(
                id=node_id,
                type=str(doc.get("kind")),
                name=str(meta.get("name")),
                provider="kubernetes",
                source=sources.get(node_id, ""),
                tags=tags,
                body=doc,
            )
        )

    folders = {node_id: str(PurePosixPath(sources.get(node_id, "")).parent) for node_id in objects}
    by_kind_name: dict[tuple[str, str], list[str]] = {}
    for node_id, doc in objects.items():
        meta = doc.get("metadata") if isinstance(doc.get("metadata"), dict) else {}
        by_kind_name.setdefault((str(doc.get("kind")), str(meta.get("name"))), []).append(node_id)

    def find(source_id: str, kind: str, name: str) -> str | None:
        candidates = by_kind_name.get((kind, name))
        if not candidates:
            return None
        namespace = _namespace(objects[source_id])
        return min(
            candidates,
            key=lambda other: (folders[other] != folders[source_id], _namespace(objects[other]) != namespace),
        )

    workloads = [
        (other_id, _namespace(other), _labels(other))
        for other_id, other in objects.items()
        if str(other.get("kind")) in {"Deployment", "StatefulSet", "DaemonSet", "Pod", "ReplicaSet"}
    ]
    by_label: dict[tuple, list[int]] = {}
    for index, (_, namespace, labels) in enumerate(workloads):
        for key, value in labels.items():
            by_label.setdefault((namespace, str(key), str(value)), []).append(index)

    for node_id, doc in objects.items():
        kind = doc.get("kind")
        spec = doc.get("spec") if isinstance(doc.get("spec"), dict) else {}
        if kind == "Service":
            selector = spec.get("selector") if isinstance(spec.get("selector"), dict) else {}
            if selector:
                key, value = next(iter(selector.items()))
                matches = [
                    workloads[index][0]
                    for index in by_label.get((_namespace(doc), str(key), str(value)), [])
                    if _selector_matches(selector, workloads[index][2])
                ]
                local = [other for other in matches if folders[other] == folders[node_id]]
                for other_id in local or matches:
                    graph.add_edge(node_id, other_id, "selector")
        refs: list[tuple[str, str]] = []
        _walk(doc, refs)
        for ref_kind, ref_name, relation in [*_links(doc), *((k, n, "reference") for k, n in refs)]:
            target = find(node_id, ref_kind, ref_name)
            if target:
                graph.add_edge(node_id, target, relation)

    return consumed
