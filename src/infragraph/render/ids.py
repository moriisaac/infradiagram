import re


class IdMap(dict):
    def __init__(self) -> None:
        super().__init__()
        self.taken: set[str] = set()


def mermaid_id(node_id: str, used: dict[str, str]) -> str:
    if node_id in used:
        return used[node_id]
    base = "n_" + re.sub(r"[^A-Za-z0-9_]", "_", node_id)
    candidate = base
    n = 2
    taken = used.taken if isinstance(used, IdMap) else set(used.values())
    while candidate in taken:
        candidate = f"{base}_{n}"
        n += 1
    taken.add(candidate)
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
