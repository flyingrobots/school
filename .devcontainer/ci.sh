#!/usr/bin/env bash
# CI's checks, in CI's order, inside the dev container (flyingrobots/school#494): the steps of
# .github/workflows/test.yml after its installs, which the entrypoint has done. `./test` with no
# command runs this. Keep the two in step.
#
# Environment: SCHOOL_TEST_POSTGRES_URL and TMPDIR, from .devcontainer/compose.yaml.
# Effects: writes $TMPDIR/junit.xml. Exit: 0 when every check passes, else the first failure's status.

main() {
  if ((BASH_VERSINFO[0] < 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] < 2))); then
    printf 'requires Bash >= 5.2; got %s\n' "$BASH_VERSION" >&2 || :
    return 2
  fi
  set -euo pipefail
  shopt -s inherit_errexit
  shopt -u patsub_replacement
  unset CDPATH GLOBIGNORE
  : "${SCHOOL_TEST_POSTGRES_URL:?SCHOOL_TEST_POSTGRES_URL required}"
  local junit="${TMPDIR:?TMPDIR required}/junit.xml"
  bunx tsc -p server
  bunx tsc -p host
  bunx tsc -p bridge
  (cd web && npx tsc -b && npm run lint && npx prettier --check "**/*.{ts,tsx}")
  # The gate below reads CI as CI sets it: every Bun.SQL test must have run.
  CI=true bun test --reporter=junit --reporter-outfile="$junit"
  CI=true bun run server/testing/postgres-gate.ts "$junit"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
