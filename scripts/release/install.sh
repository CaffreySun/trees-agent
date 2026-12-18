#!/usr/bin/env bash
# Run inside a fresh temporary directory containing package.tgz.
set -euo pipefail
scripts="$(cd "$(dirname "$0")" && pwd)"
export HOME="$PWD/home"
mkdir -p "$HOME" prefix
export npm_config_cache="$HOME/cache"
if [[ "${RUNNER_OS:-}" == Windows ]]; then
  USERPROFILE="$(cygpath -w "$HOME")"
  export USERPROFILE
  export npm_config_cache="$USERPROFILE/cache"
  bin=prefix
else
  bin=prefix/bin
fi
if [[ "${1:-}" == public ]]; then
  npm install --global --prefix ./prefix --no-audit --no-fund "trees-agent@$VERSION"
else
  npm install --global --prefix ./prefix --offline --no-audit --no-fund ./package.tgz
fi
for name in trees trees-agent; do
  actual=$("./$bin/$name" --version | tr -d '\r')
  test "$actual" = "$VERSION"
  echo "$name $actual"
done
node "$scripts/smoke.mjs"
