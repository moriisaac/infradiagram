# infradiagram

infradiagram reads infrastructure code and draws the resources it finds, plus the references between them.

Its what I need, so I decided to have everyone be part of it and also use it where necessary!! Enjoy and contribute.

![infradiagram web UI showing a Terraform web app](docs/images/infradiagram-terraform.png)

It understands:

- Terraform `.tf` files
- CloudFormation YAML and JSON
- Kustomize (`kustomization.yaml` and the manifests it lists)

Output is Mermaid by default, so you can paste the diagram into Markdown. Graphviz DOT and JSON are also available.

## Install

The command is `infradiagram`. `infragraph` on PyPI is a different project.

Requires Python 3.10 or newer. To install the latest code from `main`, including the web UI shown above:

```bash
pipx install git+https://github.com/moriisaac/infradiagram.git
# or
uv tool install git+https://github.com/moriisaac/infradiagram.git
```

infradiagram is also on [PyPI](https://pypi.org/project/infradiagram/). The current PyPI release, 0.1.0, is older than `main`: it has the previous web UI and only supports grouping by folder or tag.

```bash
pipx install infradiagram
# or
uv tool install infradiagram
```

From a checkout, for development:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
```

## CLI

```bash
infradiagram render examples/terraform-web
infradiagram render examples/cloudformation-api --format dot
infradiagram render examples/kustomize-shop --format json
infradiagram render examples/terraform-web --group-by tag:Name
infradiagram render .
```

`--group-by` accepts `folder`, `type`, `provider`, `scope` (region or namespace), or `tag:KEY`.

Optional style file:

```yaml
title: Shop
hide:
  - aws_security_group
group_by: folder
```

```bash
infradiagram render examples/terraform-web --style style.yaml -o shop.mmd
```

## Web UI

```bash
infradiagram serve
```

Open `http://127.0.0.1:43147`. Load a sample, drop files or a folder, or paste a manifest. The canvas can be panned and zoomed, and a resource can be clicked to see its definition and what it uses. Export SVG, PNG, JSON, Mermaid, or DOT from the header.

![infradiagram web UI showing a Kustomize shop overlay](docs/images/infradiagram-kustomize.png)

The face in the canvas corner is [visi](https://github.com/joshkim456/visi). It listens while you add files, works while the diagram is drawn, looks at a selected resource, and changes expression when the draw succeeds or fails. Rebuild it with `npm install --prefix face && npm run build --prefix face`.

## Tests

```bash
pytest
```

## Limits

infradiagram parses files. It does not run Terraform, CloudFormation, or `kustomize build`. A reference becomes an edge only when the target resource is in the same input. Unknown resource types still show up as nodes.

Folder reads skip `.git`, `.github`, `node_modules`, `.terraform`, `vendor`, lockfiles, and files that are not Terraform, CloudFormation, or Kubernetes. YAML and JSON files are kept only when their contents look like a CloudFormation template or a Kubernetes manifest. Those skipped files are not drawn as resources.
