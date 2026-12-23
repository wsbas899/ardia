#!/bin/bash
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "only on GitHub"; exit 1; }
plan=${1:?a plan}
repo=${PWD:?}
export W2_OUT=$repo/w2-out
home=${HOME:?}/w2
mkdir -p "$W2_OUT" "$home/apps" "$home/packed"
say() { printf 'W2 %s %s\n' "$(date -u +%H:%M:%S)" "$*"; }
name="Chromium Framework.framework"
for packed in "${AGENT_DOWNLOADS:?}"/*/*/artifact.tgz; do
  tar -xzf "$packed" -C "$home/packed"
  cat "$home/packed/commits.txt" | tee -a "$W2_OUT/commits.txt"
done
if [ -d "$home/packed/part2.app" ]; then
  rm -rf "${home:?}/packed/before.app"
  mv "$home/packed/after.app" "$home/packed/before.app"
  mv "$home/packed/part2.app" "$home/packed/after.app"
  say "before is part 1, after is part 1 and part 2"
fi
for side in before after; do
  [ -d "$home/packed/$side.app" ] || { say "no $side app"; continue; }
  mkdir -p "$home/apps/$side"
  mv "$home/packed/$side.app" "$home/apps/$side/Ardia.app"
  [ -d "$home/apps/$side/Ardia.app/Contents/Frameworks/$name" ] || cp -cR "$home/packed/$name" "$home/apps/$side/Ardia.app/Contents/Frameworks/$name"
  codesign --verify --deep --strict "$home/apps/$side/Ardia.app"
done
if [ "${2:-}" = same ]; then rm -rf "${home:?}/apps/after"; cp -cR "$home/apps/before" "$home/apps/after"; say "both sides are the before app"; fi
say "building the tools"
pids=()
swiftc -O scripts/benchmarks/desktop/acperf.swift -o "$home/acperf" & pids+=($!)
swiftc -O -swift-version 5 -parse-as-library measure-13349/rec.swift -o "$home/rec" & pids+=($!)
swiftc -O measure-13349/pixels.swift -o "$home/pixels" & pids+=($!)
swiftc -O measure-13349/label.swift -o "$home/label" & pids+=($!)
clang -dynamiclib -fobjc-arc -framework AppKit -framework QuartzCore measure-13349/glass.m -o "$home/glass.dylib" & pids+=($!)
for pid in "${pids[@]}"; do wait "$pid"; done
codesign --force --sign - "$home/glass.dylib"
for setting in reduceMotion reduceTransparency; do
  defaults write com.apple.universalaccess "$setting" -bool false || sudo -n defaults write "$home/../Library/Preferences/com.apple.universalaccess" "$setting" -bool false || say "$setting could not be written"
  defaults read com.apple.universalaccess "$setting" || true
done
xcrun swift measure-13349/screen.swift 1344 1008
sleep 2
{ sw_vers; xcrun swift measure-13349/facts.swift; } | tee "$W2_OUT/facts.txt"
if grep -Eq '"(reduceMotion|reduceTransparency)" : true' "$W2_OUT/facts.txt"; then say "motion or transparency is still reduced, so there is nothing to measure"; exit 1; fi
caffeinate -d -i -u -t 6600 &
code=0
say "measuring"
node "measure-13349/${W2_SCRIPT:-run}.mjs" "$plan" 2>&1 | tee "$W2_OUT/run.log" || code=1
uptime
[ "${W2_SCRIPT:-run}" != run ] || node measure-13349/analyse.mjs "$W2_OUT" || code=1
for look in light dark; do
  for state in open hidden peek hidden-again open-again; do
    for pair in "before-0 before-1" "after-0 after-1" "before-0 after-0" "before-1 after-1"; do
      a=$W2_OUT/still-${pair% *}-$look/$state.png b=$W2_OUT/still-${pair#* }-$look/$state.png
      [ -f "$a" ] && [ -f "$b" ] || continue
      printf '%s %s %s: ' "$look" "$state" "$pair"
      "$home/pixels" "$a" "$b" "$(sed -n 's/.*"scale" : \([0-9]*\).*/\1/p' "$W2_OUT/facts.txt" | head -1)"
    done
  done
done | tee "$W2_OUT/stills.txt"
if find "$W2_OUT" -name window.mov | grep -q .; then
  command -v ffmpeg >/dev/null || HOMEBREW_NO_AUTO_UPDATE=1 brew install -q ffmpeg > "$W2_OUT/brew.log" 2>&1 || say "no ffmpeg"
  node measure-13349/film.mjs "$W2_OUT" || code=1
fi
find "$W2_OUT" -name frames.bin -size +60M -delete
screencapture -x "$W2_OUT/end.png" || true
du -sh "$W2_OUT"
say "done with $code"
exit "$code"
