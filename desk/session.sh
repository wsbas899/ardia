#!/bin/bash
set -uo pipefail
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus" LIBGL_ALWAYS_SOFTWARE=1
echo "SESSION $1 $(loginctl show-session "${XDG_SESSION_ID:-none}" -p Active -p Remote -p Seat -p State -p Type 2>&1 | tr '\n' ' ')"
gsettings set org.gnome.shell welcome-dialog-last-shown-version 999 || true
gsettings set org.gnome.desktop.session idle-delay 0 || true
gnome-shell --headless --wayland --unsafe-mode --virtual-monitor 1280x960 > "$OUT/shell-$1.log" 2>&1 & shell=$!
for _ in $(seq 60); do [ -S "$XDG_RUNTIME_DIR/wayland-0" ] && break; sleep 0.5; done
export WAYLAND_DISPLAY=wayland-0
dbus-update-activation-environment --systemd WAYLAND_DISPLAY XDG_CURRENT_DESKTOP XDG_SESSION_TYPE LIBGL_ALWAYS_SOFTWARE
sleep 6
if [ "$1" = plain ]; then
  APPIMAGE_EXTRACT_AND_RUN=1 python3 /opt/desk/drive.py new-appimage /opt/desk/0.2.53-nightly.9.AppImage
  APPIMAGE_EXTRACT_AND_RUN=1 python3 /opt/desk/drive.py old-appimage /opt/desk/0.2.52.AppImage
else
  python3 /opt/desk/drive.py new-deb "$(dpkg -L ardia 2>/dev/null | grep -m1 '/usr/bin/ardia' || echo /usr/bin/ardia)"
  python3 /opt/desk/drive.py old-tar "$(ls /opt/desk/old/bin/ardia)"
fi
kill $shell; wait $shell 2>/dev/null
