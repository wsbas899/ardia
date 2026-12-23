#!/bin/bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=$PWD/target/desk; mkdir -p "$out"; chmod 777 "$out"
work=$(mktemp -d); chmod 755 "$work"
new=0.2.53-nightly.9 old=0.2.52
fetch() {
  curl -fsSL --retry 3 -o "$work/$2" "https://github.com/ardia-browser/ardia/releases/download/v$1/$2"
  curl -fsSL --retry 3 -o "$work/$2.sha256" "https://github.com/ardia-browser/ardia/releases/download/v$1/$2.sha256"
  [ "$(cut -d' ' -f1 "$work/$2.sha256")" = "$(sha256sum "$work/$2" | cut -d' ' -f1)" ] || { echo "bad checksum: $2"; exit 1; }
}
(sudo apt-get update -qq; sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq gnome-shell xdg-desktop-portal-gnome polkitd pkexec libpam-systemd dbus-user-session mesa-vulkan-drivers libgl1-mesa-dri python3-gi fonts-dejavu-core) > "$out/apt.log" 2>&1 & apt=$!
fetch $new "Ardia-$new-linux-x64.deb" & a=$!
fetch $new "Ardia-$new-linux-x64.AppImage" & b=$!
fetch $old "Ardia-$old-linux-x64.AppImage" & c=$!
fetch $old "Ardia-$old-linux-x64.tar.xz" & d=$!
wait $a; wait $b; wait $c; wait $d; wait $apt || { tail -20 "$out/apt.log"; exit 1; }
sudo sysctl -qw kernel.apparmor_restrict_unprivileged_userns=0 || true
sudo useradd -m -s /bin/bash tester
echo "tester:desk-password" | sudo chpasswd
sudo mkdir -p /opt/desk/old; sudo cp "$here"/* /opt/desk/; sudo chmod -R a+rX /opt/desk
sudo tar -xJf "$work/Ardia-$old-linux-x64.tar.xz" -C /opt/desk/old --strip-components=1
for v in $new $old; do sudo install -m 755 "$work/Ardia-$v-linux-x64.AppImage" "/opt/desk/$v.AppImage"; done
policy=/usr/share/polkit-1/actions/dev.ardia.linux.policy
session() {
  sudo rm -f "/run/desk-$1"
  sudo systemd-run --quiet --wait --collect --unit="desk-$1" -p User=tester -p PAMName=login -p WorkingDirectory=/home/tester \
    -p TTYPath="/dev/tty$2" -p StandardInput=tty-force -p StandardOutput="append:$out/session-$1.log" -p StandardError="append:$out/session-$1.log" -p RuntimeMaxSec=900 \
    -E XDG_SEAT=seat0 -E XDG_VTNR="$2" -E XDG_SESSION_TYPE=wayland -E XDG_SESSION_CLASS=user -E XDG_CURRENT_DESKTOP=ubuntu:GNOME -E OUT="$out" \
    /bin/bash /opt/desk/session.sh "$1" & local unit=$!
  sleep 3; sudo chvt "$2" || echo "no chvt"
  wait $unit || echo "session $1 ended with $?"
}
[ ! -e $policy ] || { echo "unexpected policy"; exit 1; }
session plain 2
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$work/Ardia-$new-linux-x64.deb" > "$out/deb.log" 2>&1 || { tail -20 "$out/deb.log"; exit 1; }
ls -l $policy; sudo systemctl restart polkit; sleep 2
session policy 3
sudo journalctl -u polkit --no-pager -o cat | tail -40 > "$out/polkit.log" || true
sudo chown -R "$(id -u)" "$out"
grep -ah "^RESULT\|^SESSION" "$out"/session-*.log || true
ls "$out"
