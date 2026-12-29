#!/usr/bin/env bash
# Called by the existing Pages workflow. Only a fast-forward of the checked
# base can become a new ledger. A superseded build gets no deployment output.
set -euo pipefail

: "${GITHUB_OUTPUT:?Missing Actions output file}"
[[ "${GITHUB_ACTIONS:-}" == true && "${GITHUB_REF:-}" == refs/heads/main ]] || {
  echo 'This script only publishes main in GitHub Actions' >&2
  exit 1
}
case "${GITHUB_EVENT_NAME:-}" in
  push|schedule|workflow_dispatch) ;;
  *) echo 'Unexpected event' >&2; exit 1 ;;
esac
base=$(git rev-parse --verify HEAD)
remote_head() {
  local remote
  remote=$(git ls-remote --exit-code origin refs/heads/main) || return 1
  [[ "$remote" =~ ^[0-9a-f]{40}[[:space:]]refs/heads/main$ ]] || return 1
  printf '%s\n' "${remote%%[[:space:]]*}"
}
superseded() {
  echo "::notice::Main moved past $base. Skipping the obsolete ledger and Pages artifact."
  exit 0
}

current=$(remote_head)
[[ "$base" == "$current" ]] || superseded

if [[ "$GITHUB_EVENT_NAME" != push ]]; then
  files=(mirror-site/data.json mirror-site/history.json mirror-site/quant-state.json)
  git add -- "${files[@]}"
  if ! git diff --cached --quiet -- "${files[@]}"; then
    git -c user.name=gold-signal-bot -c user.email=actions@users.noreply.github.com \
      commit --only -m 'data: refresh gold signals' -- "${files[@]}"
    if ! result=$(LC_ALL=C git push --porcelain origin HEAD:refs/heads/main 2>&1); then
      printf '%s\n' "$result" >&2
      # Only a confirmed branch race may be skipped. Fail on network errors,
      # hook failures, and permission problems, even when the branch moved.
      if grep -Eq '^!.*(\[rejected\] \((non-fast-forward|fetch first)\)|\[remote rejected\] \(failed to update ref\))$' <<< "$result"; then
        current=$(remote_head)
        [[ "$base" == "$current" ]] || superseded
      fi
      exit 1
    fi
    printf '%s\n' "$result"
  fi
fi
revision=$(git rev-parse HEAD)
current=$(remote_head)
[[ "$revision" == "$current" ]] || superseded
printf 'revision=%s\n' "$revision" >> "$GITHUB_OUTPUT"
