#!/bin/bash
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "only on GitHub"; exit 1; }
BEFORE=f574d9eee94333902e99d126b1b6cbf042d0dda1
AFTER=2f07fe97da134363f7f77411f3b409daca70e5c4
began=$(date +%s)
repo=${PWD:?}
out=$repo/w2-apps
work=${RUNNER_TEMP:?}/w2
mkdir -p "$out/logs" "$work/apps"
say() { printf 'W2 %s +%ss %s\n' "$(date -u +%H:%M:%S)" "$(($(date +%s) - began))" "$*"; }
{
  sw_vers
  sysctl -n machdep.cpu.brand_string hw.ncpu hw.memsize hw.model
  system_profiler SPDisplaysDataType
  xcrun swift "$repo/measure-13349/facts.swift"
  df -h /
} > "$out/logs/facts.txt" 2>&1 || say "a runner fact couldn't be read"
cat "$out/logs/facts.txt"
only=${1:-}
[ -z "$only" ] || [[ "$only" =~ ^[0-9a-f]{40}$ ]] || { echo "a full commit id"; exit 1; }
git fetch -q --depth=1 origin "$BEFORE" "$AFTER" ${only:+"$only"}
git worktree add -q --detach "$work/src" "$BEFORE"
export CARGO_TARGET_DIR=$work/target
name="Chromium Framework.framework"
build() {
  local side=$1 sha=$2 last=$3 pid code=0
  git -C "$work/src" checkout -q --detach "$sha"
  [ "$(git -C "$work/src" rev-parse HEAD)" = "$sha" ]
  say "building $side $sha"
  (cd "$work/src" && exec scripts/build-gpui-macos.sh --release --out "$work/apps/$side") > "$out/logs/build-$side.log" 2>&1 &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ $(($(date +%s) - began)) -ge "$last" ]; then
      say "$side: out of time, stopped"
      kill -TERM "$pid" 2>/dev/null || true
      wait "$pid" || true
      return 1
    fi
    sleep 5
  done
  wait "$pid" || code=$?
  tail -4 "$out/logs/build-$side.log"
  [ "$code" = 0 ] || { tail -60 "$out/logs/build-$side.log"; say "$side failed with $code"; return 1; }
  shasum -a 256 "$work/apps/$side/Ardia.app/Contents/MacOS/ardia"
  say "$side built"
}
keep() {
  local side=$1 from=$work/apps/$1/Ardia.app
  printf '%s %s\n' "$side" "$2" >> "$out/commits.txt"
  if [ ! -d "$out/$name" ]; then
    cp -cR "$from/Contents/Frameworks/$name" "$out/$name"
  elif ! diff -rq "$out/$name" "$from/Contents/Frameworks/$name"; then
    say "$side has its own framework"
    cp -cR "$from" "$out/$side.app"
    return
  fi
  cp -cR "$from" "$out/$side.app"
  rm -rf "${out:?}/$side.app/Contents/Frameworks/$name"
}
if [ -n "$only" ]; then
  build part2 "$only" 6300
  keep part2 "$only"
  say "done"
  exit 0
fi
build before "$BEFORE" 6300
keep before "$BEFORE"
if build after "$AFTER" 6300; then keep after "$AFTER"; else say "the after app is missing"; fi
du -sh "$out"/*
say "done"
