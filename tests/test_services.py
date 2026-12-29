from infragraph.project import build_graph
from infragraph.render import render
from infragraph.services import owner_of, service_view


def doc(kind, name, app=None, spec="  {}"):
    labels = f"  labels:\n    app: {app}\n    team: core\n" if app else ""
    return f"apiVersion: v1\nkind: {kind}\nmetadata:\n  name: {name}\n{labels}spec:\n{spec}\n"


def workload(name, env=""):
    return doc("Deployment", name, name, f"  template:\n    metadata:\n      labels:\n        app: {name}\n    spec:\n      serviceAccountName: {name}\n      containers:\n        - name: c\n          env:\n            - name: URL\n              value: {env or 'none'}")


def test_services_collapse_and_link():
    docs = [
        workload("api", "http://worker:8080/jobs"),
        doc("Service", "api", "api", "  selector:\n    app: api"),
        doc("HTTPRoute", "public", spec="  rules:\n    - backendRefs:\n        - name: api"),
        doc("ServiceAccount", "api", "api"),
        workload("worker"),
        doc("Service", "worker", "worker", "  selector:\n    app: worker"),
    ]
    view = service_view(build_graph({"a.yaml": "---\n".join(docs)}))
    assert sorted(n.name for n in view.nodes) == ["api", "worker"]
    api = next(n for n in view.nodes if n.name == "api")
    assert "HTTPRoute/public" in api.body["members"]
    assert owner_of(api) == "core"
    assert [(e.source, e.target) for e in view.edges] == [("service:api", "service:worker")]
    assert "core · 3 resources" in render(view, "svg")


def test_service_view_drops_iac_noise():
    graph = build_graph({"main.tf": 'resource "aws_s3_bucket" "b" {}\nresource "aws_s3_bucket_policy" "p" { bucket = aws_s3_bucket.b.id }\n'})
    assert [n.id for n in service_view(graph).nodes] == ["aws_s3_bucket.b"]


def test_cli_service_view(tmp_path):
    import json

    from typer.testing import CliRunner

    from infragraph.cli import app

    (tmp_path / "a.yaml").write_text(workload("api"))
    runner = CliRunner()
    data = json.loads(runner.invoke(app, ["draw", str(tmp_path), "-f", "json", "--view", "services"]).stdout)
    assert data["nodes"][0]["members"] == ["Deployment/api"]
    (tmp_path / ".infradiagram.yml").write_text("view: services\n")
    data = json.loads(runner.invoke(app, ["render", str(tmp_path), "-f", "json"]).stdout)
    assert data["nodes"][0]["provider"] == "service"
    assert runner.invoke(app, ["draw", str(tmp_path), "--view", "nope"]).exit_code == 1
