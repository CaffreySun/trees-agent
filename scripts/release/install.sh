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
  # npm's install index can lag behind the version endpoint and tarball.
  for ((attempt=1; ; attempt++)); do
    if npm install --global --prefix ./prefix --no-audit --no-fund --prefer-online "trees-agent@$VERSION" 2>npm-install.log; then
      cat npm-install.log >&2
      break
    else
      status=$?
    fi
    if (( attempt > 20 )) || ! grep -Eq '^npm (error|ERR!) code ETARGET$' npm-install.log; then
      cat npm-install.log >&2
      exit "$status"
    fi
    echo "Waiting for the npm install index ($attempt/20)"
    sleep 15
  done
else
  npm install --global --prefix ./prefix --offline --no-audit --no-fund ./package.tgz
fi
for name in trees trees-agent; do
  actual=$("./$bin/$name" --version | tr -d '\r')
  test "$actual" = "$VERSION"
  echo "$name $actual"
done
node "$scripts/smoke.mjs"
