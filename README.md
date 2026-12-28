# InfraGraph

InfraGraph reads infrastructure code and draws the resources it finds, plus the references between them.

It understands:

- Terraform `.tf` files
- CloudFormation YAML and JSON
- Kustomize (`kustomization.yaml` and the manifests it lists)

Output is Mermaid by default, so you can paste the diagram into Markdown. Graphviz DOT and JSON are also available.

## Install

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

## CLI

```bash
infragraph render examples/terraform-web
infragraph render examples/cloudformation-api --format dot
infragraph render examples/kustomize-shop --format json
infragraph render examples/terraform-web --group-by tag:Name
```

Optional style file:

```yaml
title: Shop
hide:
  - aws_security_group
group_by: folder
```

```bash
infragraph render examples/terraform-web --style style.yaml -o shop.mmd
```

## Web UI

```bash
infragraph serve
```

Open `http://127.0.0.1:43147`. Load a sample, upload files, or paste a manifest, then copy the Mermaid or download DOT.

## Tests

```bash
pytest
```

## Limits

InfraGraph parses files. It does not run Terraform, CloudFormation, or `kustomize build`. A reference becomes an edge only when the target resource is in the same input. Unknown resource types still show up as nodes.
