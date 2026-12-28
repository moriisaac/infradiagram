#!/usr/bin/env bash
set -euo pipefail

if [ -z "${INPUT_BASE}" ]; then
  echo "::error::Set the base input when running outside a pull request."
  exit 1
fi

if ! git cat-file -e "${INPUT_BASE}^{commit}" 2>/dev/null; then
  git fetch --no-tags --depth=1 origin "${INPUT_BASE}"
  INPUT_BASE="$(git rev-parse FETCH_HEAD)"
fi

dir="$(mktemp -d "${RUNNER_TEMP}/infradiagram.XXXXXX")"
args=(diff "${INPUT_PATH}" --base "${INPUT_BASE}")
if [ -n "${INPUT_GROUP_BY:-}" ]; then
  args+=(--group-by "${INPUT_GROUP_BY}")
fi

infradiagram "${args[@]}" --output "${dir}/diff.svg" --summary "${dir}/summary.md"

changed=false
diagram=""
if [ -f "${dir}/diff.svg" ]; then
  changed=true
  diagram="${dir}/diff.svg"
fi

cat "${dir}/summary.md" >> "${GITHUB_STEP_SUMMARY}"
{
  echo "changed=${changed}"
  echo "dir=${dir}"
  echo "summary=${dir}/summary.md"
  echo "diagram=${diagram}"
} >> "${GITHUB_OUTPUT}"
