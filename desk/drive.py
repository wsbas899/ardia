import json, os, pathlib, re, socket, subprocess, sys, time
import gi
from gi.repository import Gio, GLib

label, command = sys.argv[1], sys.argv[2]
out = pathlib.Path(os.environ["OUT"])
home = pathlib.Path.home() / f"r-{label}"
data = home / "data"
data.mkdir(parents=True)
settings = {"defaultProfileId": "default", "onboardingCompleted": True, "cliControl": True, "restoreSession": True, "warnBeforeQuitting": False, "warnBeforeClosingWindow": False, "warnBeforeClosingLastTab": False}
session = {"version": 2, "profiles": {"default": {"id": "default", "name": "Personal", "color": "#007AFF", "icon": None, "createdAt": 1}}, "profileOrder": ["default"],
    "windows": [{"id": "w1", "profileId": "default", "incognito": False, "sidebarOpen": True, "frame": [80, 80, 1080, 720], "createdAt": 1, "tabIds": [], "activeTabIds": {}}],
    "windowOrder": ["w1"], "focusedWindowId": "w1", "tabs": [], "groups": [], "splits": [], "closedTabs": [], "closedWindows": [], "closedGroups": [], "cleanedTabs": [], "settings": settings}
(data / "session.json").write_text(json.dumps(session))
(data / "telemetry.json").write_text('{"sharing":false,"installId":null,"decidedAt":1,"askDoneAt":1}')
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
shots = [0]


def call_bus(name, path, interface, method, arguments=None):
    return bus.call_sync(name, path, interface, method, arguments, None, Gio.DBusCallFlags.NONE, 10000, None)


def shot(name):
    shots[0] += 1
    file = out / f"{label}-{shots[0]:02}-{name}.png"
    try:
        call_bus("org.gnome.Shell", "/org/gnome/Shell/Screenshot", "org.gnome.Shell.Screenshot", "Screenshot", GLib.Variant("(bbs)", (True, False, str(file))))
    except GLib.Error as problem:
        print("no picture", problem.message, flush=True)


remote = call_bus("org.gnome.Mutter.RemoteDesktop", "/org/gnome/Mutter/RemoteDesktop", "org.gnome.Mutter.RemoteDesktop", "CreateSession").unpack()[0]
call_bus("org.gnome.Mutter.RemoteDesktop", remote, "org.gnome.Mutter.RemoteDesktop.Session", "Start")


def key(symbol):
    for down in (True, False):
        call_bus("org.gnome.Mutter.RemoteDesktop", remote, "org.gnome.Mutter.RemoteDesktop.Session", "NotifyKeyboardKeysym", GLib.Variant("(ub)", (symbol, down)))
        time.sleep(0.05)


def ask(method, **params):
    with socket.socket(socket.AF_UNIX) as line:
        line.settimeout(15)
        line.connect(str(data / "ArdiaControl.sock"))
        line.sendall(json.dumps({"id": 1, "method": method, "params": params}).encode() + b"\n")
        reader = line.makefile()
        while True:
            answer = json.loads(reader.readline())
            if answer.get("id") == 1:
                return answer.get("result", answer)


def until(test, seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            if test():
                return True
        except (OSError, ValueError):
            pass
        time.sleep(0.25)
    return False


def click(spot):
    print("click", spot, str(ask("input", window="settings", actions=[{"type": "click", "x": spot[0], "y": spot[1]}]))[:120], flush=True)


log = out / f"{label}-app.log"
env = os.environ | {"HOME": str(home), "ARDIA_DATA_DIR": str(data), "ARDIA_TEST_INPUT": "1", "RUST_LOG": "info"}
unit = f"app-gnome-ardia-{os.getpid()}.scope"
app = subprocess.Popen(["systemd-run", "--user", "--scope", "--quiet", "--collect", f"--unit={unit}", command, "--no-onboarding", "--ozone-platform=wayland", "--password-store=basic"],
    env=env, stdout=log.open("w"), stderr=subprocess.STDOUT, start_new_session=True)


def answers():
    return "".join(found[0] for found in re.findall(r"the engine answered (\w+)", log.read_text(errors="replace")))


def kits():
    return len([p for p in home.rglob("*Recovery Kit*") if p.is_file()])


result = {}
try:
    result["started"] = until(lambda: ask("status").get("started"), 90)
    print(str(ask("status"))[:200], flush=True)
    ask("open_url", url="ardia://settings/general")
    time.sleep(4)
    click((100, 25))
    ask("input", window="settings", actions=[{"type": "text", "text": "sync"}])
    time.sleep(1)
    click((100, 75))
    time.sleep(2)
    shot("row")
    click((829, 586))
    result["on"] = until(lambda: ask("sync.status").get("enabled"), 20)
    time.sleep(3)
    shot("sheet")
    click((641, 446))
    time.sleep(5)
    shot("dialog")
    key(0xFF0D)
    time.sleep(6)
    shot("after-return")
    result["first"], result["files"] = answers(), kits()
    for letter in "desk-password":
        key(ord(letter))
    key(0xFF0D)
    time.sleep(5)
    shot("after-typing")
    result["then"], result["files then"] = answers(), kits()
    click((573, 446))
    time.sleep(1.5)
    click((673, 586))
    time.sleep(2)
    click((334, 352))
    time.sleep(6)
    shot("code")
    key(0xFF1B)
    time.sleep(2)
    result["end"] = answers()
finally:
    print("RESULT", label, json.dumps(result), flush=True)
    try:
        ask("quit")
    except (OSError, ValueError):
        pass
    time.sleep(4)
    subprocess.run(["systemctl", "--user", "stop", unit], check=False)
