#!/bin/bash
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "only on GitHub"; exit 1; }
export W2_OUT=${PWD:?}/w2-out W2_SETTLE=4000 W2_VISIT=2500
home=${HOME:?}/w2
mkdir -p "$W2_OUT" "$home/apps/before"
base=https://github.com/ardia-browser/ardia/releases/download/v0.2.53-nightly.9 name=Ardia-0.2.53-nightly.9-linux-x64.tar.xz
curl -fsSL -o "$home/$name" "$base/$name" &
curl -fsSL -o "$home/$name.sha256" "$base/$name.sha256" &
scripts/linux/apt-install.sh xvfb libgtk-3-0t64 libnss3 libasound2t64 libgbm1 mesa-vulkan-drivers libvulkan1 imagemagick xdotool x11-apps > "$W2_OUT/apt.log" 2>&1 || { tail -20 "$W2_OUT/apt.log"; exit 1; }
wait
[ "$(sha256sum "$home/$name" | cut -d' ' -f1)" = "$(cut -d' ' -f1 "$home/$name.sha256")" ]
tar -xJf "$home/$name" -C "$home/apps/before" --strip-components=1
cp -a "$home/apps/before" "$home/apps/after"
ls "$home/apps/before" "$home/apps/before/bin"
Xvfb :77 -screen 0 1600x1000x24 -nolisten tcp &
export DISPLAY=:77
sleep 2
code=0
node "measure-13349/${2:-run}.mjs" "$1" 2>&1 | tee "$W2_OUT/run.log" || code=1
import -window root "$W2_OUT/end.png" || true
[ "${2:-run}" != run ] || node measure-13349/analyse.mjs "$W2_OUT" || code=1
exit "$code"
