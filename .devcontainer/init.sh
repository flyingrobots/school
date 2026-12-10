#!/bin/sh
# Prepares a checkout for the devcontainer (flyingrobots/school#494). Run on the host by
# devcontainer.json's initializeCommand and by ./test, before compose starts anything.
#
# Usage: .devcontainer/init.sh <checkout>
# Tools: git (2.31 or later), cksum. Effects: writes <checkout>/.devcontainer/.env (gitignored) with
# COMPOSE_PROJECT_NAME (school-test- and a checksum of the path, so each checkout has containers,
# a network and package volumes of its own), SCHOOL_WORKSPACE (the checkout's physical path),
# SCHOOL_GIT_COMMON (its git directory, which a worktree's .git file names) and SCHOOL_TMP
# (/tmp/school-test-<checksum>: where a test makes a directory a sibling container mounts, outside
# the checkout); creates SCHOOL_TMP.
# Exit: 0, or 2 on a bad argument or a path compose cannot carry.
set -eu

if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  printf 'usage: %s <checkout>\n' "$0" >&2 || :
  exit 2
fi
ws=$(cd -- "$1" && pwd -P)
case $ws in
*'
'* | *'$'* | *'"'* | *"'"*)
  printf 'init.sh: compose cannot carry this path in .env: %s\n' "$ws" >&2 || :
  exit 2
  ;;
*) ;;
esac
common=$(git -C "$ws" rev-parse --path-format=absolute --git-common-dir)
sum=$(printf '%s' "$ws" | cksum)
sum=${sum%% *}

umask 077
scratch=$(cd /tmp && pwd -P)/school-test-$sum
mkdir -p -- "$scratch"
tmp=$(mktemp "$ws/.devcontainer/.env.XXXXXXXX")
# Single-quoted, so compose reads each value as written: a ' #' or a trailing blank cannot cut it.
printf "COMPOSE_PROJECT_NAME=school-test-%s\nSCHOOL_WORKSPACE='%s'\nSCHOOL_GIT_COMMON='%s'\nSCHOOL_TMP='%s'\n" \
  "$sum" "$ws" "$common" "$scratch" >"$tmp"
mv -f -- "$tmp" "$ws/.devcontainer/.env"
