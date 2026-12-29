#!/usr/bin/env bash
set -euo pipefail

marker="<!-- infradiagram:${INPUT_PATH} -->"
run_url="${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}"
body_file="$(mktemp)"

{
  echo "${marker}"
  cat "${SUMMARY}"
  if [ "${CHANGED}" = "true" ]; then
    echo
    echo "[Download the SVG diagram](${run_url}#artifacts)"
  fi
} > "${body_file}"

existing="$(gh api --paginate "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/comments" |
  jq -r --arg marker "${marker}" '.[] | select(.body | startswith($marker)) | .id' | head -n 1 || true)"

if [ -n "${existing}" ]; then
  request=(--method PATCH "repos/${GITHUB_REPOSITORY}/issues/comments/${existing}")
elif [ "${CHANGED}" = "true" ]; then
  request=(--method POST "repos/${GITHUB_REPOSITORY}/issues/${PR_NUMBER}/comments")
else
  exit 0
fi

if ! gh api "${request[@]}" -F "body=@${body_file}" > /dev/null; then
  echo "::warning::Could not comment on the pull request. Grant pull-requests: write, or read the job summary."
fi
