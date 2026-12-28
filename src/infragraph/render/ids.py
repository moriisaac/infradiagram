import re


def mermaid_id(node_id: str, used: dict[str, str]) -> str:
    if node_id in used:
        return used[node_id]
    base = "n_" + re.sub(r"[^A-Za-z0-9_]", "_", node_id)
    candidate = base
    n = 2
    taken = set(used.values())
    while candidate in taken:
        candidate = f"{base}_{n}"
        n += 1
    used[node_id] = candidate
    return candidate


def mermaid_text(value: str) -> str:
    return (
        value.replace("\\", "\\\\")
        .replace('"', "#quot;")
        .replace("<", "#lt;")
        .replace(">", "#gt;")
        .replace("\n", " ")
    )
