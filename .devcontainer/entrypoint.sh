#!/usr/bin/env bash
# The dev container's entrypoint (flyingrobots/school#494).
#
# Started as root, it gives the image's `node` user (uid 1000) the three package volumes and the
# Docker socket's group, then runs itself again as `node`, never root: a test that makes a file
# unreadable must find it unreadable. As `node`, it installs each package folder (server/, host/,
# web/) into its named volume from its lockfile, as CI does, unless the volume already holds an
# install of that exact lockfile; then it runs the command.
#
# Tools: setpriv, chown, stat, env, bun, npm, sha256sum.
# Environment: SCHOOL_WORKSPACE (required), the checkout's path. Effects: as root, changes the owner of <folder>/node_modules (the volumes' roots
# only); as node, writes <folder>/node_modules and its stamp .school-lockfile-sha256. Exit: the
# command's status, or the failed step's.

readonly FOLDERS=(server host web)

# as_node WORKSPACE ARGS... : runs this script again as `node`, with the socket's group when
# there is one, after giving `node` WORKSPACE's package volumes.
as_node() {
  local ws=$1 socket=/var/run/docker.sock group folder
  shift
  local -a groups=(--clear-groups)
  for folder in "${FOLDERS[@]}"; do
    chown node:node -- "$ws/$folder/node_modules"
  done
  if [[ -S $socket ]]; then
    group=$(stat -c %g -- "$socket")
    groups=(--groups "$group")
  fi
  # The environment compose set is kept; only the user's own names change.
  exec setpriv --reuid=node --regid=node "${groups[@]}" -- env HOME=/home/node USER=node "$0" "$@"
}

# install_folder DIR LOCKFILE COMMAND... : runs COMMAND in DIR unless DIR/node_modules holds an
# install of LOCKFILE's exact bytes; then records them. Returns the install's status.
install_folder() {
  local dir=$1 lockfile=$2 want have='' stamp
  shift 2
  stamp="$dir/node_modules/.school-lockfile-sha256"
  if ! want=$(sha256sum -- "$dir/$lockfile"); then
    return 1
  fi
  want=${want%% *}
  if [[ -f $stamp ]]; then have=$(<"$stamp"); fi
  if [[ $have == "$want" ]]; then return 0; fi
  printf 'school-dev: installing %s from %s\n' "$dir" "$lockfile" >&2 || :
  if ! (cd -- "$dir" && "$@"); then
    return 1
  fi
  printf '%s\n' "$want" >"$stamp"
}

main() {
  if ((BASH_VERSINFO[0] < 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] < 2))); then
    printf 'requires Bash >= 5.2; got %s\n' "$BASH_VERSION" >&2 || :
    return 2
  fi
  set -euo pipefail
  shopt -s inherit_errexit
  shopt -u patsub_replacement
  unset CDPATH GLOBIGNORE
  : "${SCHOOL_WORKSPACE:?SCHOOL_WORKSPACE required: run .devcontainer/init.sh first}"
  if ((EUID == 0)); then
    as_node "$SCHOOL_WORKSPACE" "$@"
  fi
  install_folder "$SCHOOL_WORKSPACE/server" bun.lock bun install --frozen-lockfile
  install_folder "$SCHOOL_WORKSPACE/host" bun.lock bun install --frozen-lockfile
  install_folder "$SCHOOL_WORKSPACE/web" package-lock.json npm ci --no-audit --no-fund
  exec "$@"
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
