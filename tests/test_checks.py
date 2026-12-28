import json

from infragraph.checks import run_checks, to_sarif
from infragraph.project import build_graph


def rules(files):
    return {f.rule for f in run_checks(build_graph(files))}


def test_terraform_checks():
    tf = '''
resource "aws_security_group" "web" {
  ingress {
    from_port = 22
    to_port = 22
    cidr_blocks = ["0.0.0.0/0"]
  }
}
resource "aws_db_instance" "db" {
  publicly_accessible = true
}
resource "aws_iam_role_policy" "p" {
  policy = jsonencode({ Statement = [{ Effect = "Allow", Action = "*", Resource = "*" }] })
}
'''
    assert {"open-ingress", "public-database", "wildcard-iam", "orphan"} <= rules({"main.tf": tf})


def test_cloudformation_checks():
    cfn = json.dumps({"Resources": {
        "Sg": {"Type": "AWS::EC2::SecurityGroup", "Properties": {"SecurityGroupIngress": [{"CidrIp": "0.0.0.0/0", "FromPort": 22}]}},
        "Role": {"Type": "AWS::IAM::Policy", "Properties": {"PolicyDocument": {"Statement": [{"Effect": "Allow", "Action": "*"}]}}},
    }})
    assert {"open-ingress", "wildcard-iam"} <= rules({"t.json": cfn})


def test_kubernetes_checks():
    k8s = '''apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  template:
    spec:
      containers:
        - name: web
          image: nginx:latest
          securityContext:
            privileged: true
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: unused
'''
    found = rules({"a.yaml": k8s})
    assert {"privileged-container", "missing-limits", "missing-probe", "latest-image", "unused-config"} <= found
    graph = build_graph({"a.yaml": k8s})
    assert "missing-probe" not in {f.rule for f in run_checks(graph, ["missing-probe"])}
    sarif = json.loads(to_sarif(run_checks(graph), "infra/"))
    assert sarif["runs"][0]["results"][0]["locations"][0]["physicalLocation"]["artifactLocation"]["uri"] == "infra/a.yaml"
