import ctypes, http.server, json, os, pathlib, random, shutil, subprocess, sys, threading, time, traceback
from ctypes import wintypes

WORK, FILE, PART, COUNT, PAUSE = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3], int(sys.argv[4]), float(sys.argv[5])
OUT, DATA = WORK / "out", pathlib.Path(os.environ["LOCALAPPDATA"]) / "check-data"
APP = pathlib.Path(os.environ["LOCALAPPDATA"]) / "Programs" / "Ardia" / "Ardia.exe"
BEGAN = time.monotonic()
LIMIT = 58 * 60
user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
CALLBACK = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.EnumWindows.argtypes = [CALLBACK, wintypes.LPARAM]
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.CreateRemoteThread.argtypes = [wintypes.HANDLE, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p]
kernel32.CreateRemoteThread.restype = wintypes.HANDLE
kernel32.GetModuleHandleW.argtypes, kernel32.GetModuleHandleW.restype = [wintypes.LPCWSTR], ctypes.c_void_p
kernel32.GetProcAddress.argtypes, kernel32.GetProcAddress.restype = [ctypes.c_void_p, ctypes.c_char_p], ctypes.c_void_p
LOG = open(OUT / "steps.jsonl", "a", encoding="utf-8", buffering=1)


def note(**row):
    LOG.write(json.dumps({"t": round(time.monotonic() - BEGAN, 2), "at": time.strftime("%H:%M:%S", time.gmtime()), **row}) + "\n")


class Pages(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<!doctype html><title>Page</title><p>Made up</p><script>setInterval(() => fetch('/x').catch(() => 0), 700)</script>"
        self.send_response(200)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.send_header("set-cookie", "made=up; Max-Age=864000; Path=/")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Pages)
threading.Thread(target=server.serve_forever, daemon=True).start()
SITE = f"http://127.0.0.1:{server.server_port}/"


def collect():
    seen = set()
    while True:
        for depth in ("reports", "*/reports", "*/*/reports", "*/*/*/reports"):
            for folder in DATA.glob(depth):
                for file in folder.iterdir():
                    try:
                        size = file.stat().st_size
                        if not size or (str(file), size) in seen:
                            continue
                        (OUT / "reports").mkdir(exist_ok=True)
                        shutil.copyfile(file, OUT / "reports" / file.name)
                        seen.add((str(file), size))
                        note(event="report", name=file.name, size=size, folder=str(folder.relative_to(DATA)))
                    except OSError:
                        pass
        time.sleep(2)


def session():
    return {"version": 2, "profiles": {"default": {"id": "default", "name": "Personal", "color": "#007AFF", "icon": None, "createdAt": 1}}, "profileOrder": ["default"],
            "windows": [{"id": "w1", "profileId": "default", "incognito": False, "sidebarOpen": True, "frame": [0, 0, 900, 640], "createdAt": 1, "tabIds": [], "activeTabIds": {}}],
            "windowOrder": ["w1"], "focusedWindowId": "w1", "tabs": [], "groups": [], "splits": [], "closedTabs": [], "closedWindows": [], "closedGroups": [], "cleanedTabs": [],
            "settings": {"defaultProfileId": "default", "onboardingCompleted": True, "cliControl": True, "restoreSession": True, "warnBeforeQuitting": False,
                         "warnBeforeClosingWindow": False, "warnBeforeClosingLastTab": False}}


class Ended(Exception):
    pass


class Ardia:
    def __init__(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("ARDIA_")}
        env.update(ARDIA_DATA_DIR=str(DATA), ARDIA_TEST="appDialog", ARDIA_TEST_TELEMETRY_ENDPOINT="http://127.0.0.1:9/x", RUST_LOG="info")
        self.process = subprocess.Popen([str(APP), "--no-onboarding"], cwd=APP.parent, env=env, stdout=open(OUT / "app.txt", "ab"), stderr=subprocess.STDOUT)
        self.n, self.rest, self.pipe = 0, b"", None
        until, last = time.monotonic() + 90, None
        while time.monotonic() < until:
            self.check()
            try:
                self.pipe = self.pipe or self.find()
                if self.pipe:
                    self("hello", protocol=4)
                    if self("status").get("started"):
                        note(event="started", pid=self.process.pid)
                        return
            except (OSError, RuntimeError, ValueError) as problem:
                last = repr(problem)
                if "in time" not in last:
                    self.pipe, self.rest = None, b""
            time.sleep(0.3)
        subprocess.run(["taskkill", "/F", "/T", "/IM", "Ardia.exe"], capture_output=True, check=False)
        raise RuntimeError(f"no answer, last {last}, files {sorted(x.name for x in DATA.iterdir())[:40]}")

    def check(self):
        if self.process.poll() is not None:
            raise Ended(self.process.returncode)

    def find(self):
        file = DATA / "ardia.pipes"
        if not file.exists():
            return None
        slots = [line.strip().lower() for line in file.read_text().splitlines() if len(line.strip()) == 32]
        for name in os.listdir("\\\\.\\pipe\\"):
            if name.lower().startswith("ardia-control-") and any(name.lower().endswith("-" + slot) for slot in slots):
                return open("\\\\.\\pipe\\" + name, "r+b", buffering=0)
        return None

    def __call__(self, method, **params):
        self.n += 1
        number, answer = self.n, {}
        pipe = self.pipe

        def talk():
            try:
                pipe.write((json.dumps({"id": number, "method": method, "params": params}) + "\n").encode())
                while True:
                    while b"\n" in self.rest:
                        line, self.rest = self.rest.split(b"\n", 1)
                        reply = json.loads(line)
                        if reply.get("id") == number:
                            answer["reply"] = reply
                            return
                    chunk = pipe.read(1 << 16)
                    if not chunk:
                        raise OSError("closed")
                    self.rest += chunk
            except (OSError, ValueError) as problem:
                answer["problem"] = problem

        thread = threading.Thread(target=talk, daemon=True)
        thread.start()
        thread.join(60)
        if "reply" in answer:
            if answer["reply"].get("error"):
                raise RuntimeError(f"{method}: {answer['reply']['error']}")
            return answer["reply"].get("result")
        for _ in range(100):
            self.check()
            time.sleep(0.1)
        raise RuntimeError(f"{method}: {answer.get('problem', 'no answer')}")

    def windows(self):
        found = []

        def each(handle, _):
            owner = wintypes.DWORD()
            user32.GetWindowThreadProcessId(wintypes.HWND(handle), ctypes.byref(owner))
            if owner.value == self.process.pid and user32.IsWindowVisible(wintypes.HWND(handle)):
                text = ctypes.create_unicode_buffer(200)
                user32.GetWindowTextW(wintypes.HWND(handle), text, 200)
                found.append((handle, text.value))
            return True

        user32.EnumWindows(CALLBACK(each), 0)
        return found

    def settings(self):
        return [handle for handle, title in self.windows() if "Settings" in title]

    def open_settings(self):
        self("open_url", url="ardia://settings/profiles")
        for _ in range(100):
            if self.settings():
                return
            time.sleep(0.1)
        raise RuntimeError(f"settings didn't open, windows {self.windows()}")

    def close_settings(self):
        for handle in self.settings():
            user32.PostMessageW(handle, 0x10, 0, 0)

    def create(self, name):
        return self("profiles.create", name=name, color=random.choice(["blue", "green", "red", "orange"]))["id"]

    def delete(self, profile):
        (DATA / "dialog.json.pick").write_text("confirm")
        answer = self("profiles.delete", profile=profile)
        if not answer.get("deleted"):
            raise RuntimeError(f"not deleted: {answer}")

    def window(self, profile, pages=1):
        made = self("windows.create", profile=profile, url=SITE + "0")
        window = made.get("id") or made.get("window")
        for n in range(1, pages):
            self("new_tab", url=f"{SITE}{n}", window=window)
        return window

    def show(self, profile, window=None):
        self("windows.switchProfile", window=window or self.main(), profile=profile)

    def main(self):
        return [row["id"] for row in self("windows") if row["kind"] == "normal"][0]

    def fewer(self):
        for row in [row for row in self("windows") if row["kind"] == "normal"][2:]:
            self("windows.close", window=row["id"])


def shot(name):
    script = ("Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; "
              f"[System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('{OUT / (name + '.png')}')")
    subprocess.run(["powershell", "-NoProfile", "-Command", script], timeout=60, check=False)


state = {"app": None}


def app():
    if state["app"] is None:
        state["app"] = Ardia()
    return state["app"]


def rest(seconds):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        app().check()
        time.sleep(0.25)


def others(a):
    return [row["id"] for row in a("profiles.list") if row["id"] != "default"]


def make(a, number):
    a.create(f"New {number}")


def switch(a, number):
    while len(others(a)) < 3:
        a.create(f"Switch {number}")
    a.show(random.choice(others(a)) if number % 2 else "default")


def rename(a, number):
    if not others(a):
        a.create("Rename")
    a("profiles.update", profile=random.choice(others(a)), name=f"Name {number}")


def delete(a, number):
    made = a.create(f"Delete {number}")
    a.open_settings()
    rest(3)
    a.delete(made)


def pages(a, number):
    made = a.create(f"Pages {number}")
    a.window(made, 3)
    rest(4)
    a.show("default", a.window("default"))
    a.open_settings()
    rest(1)
    a.delete(made)


def shown(a, number):
    made = a.create(f"Shown {number}")
    a.show(made)
    a("new_tab", url=SITE + "shown")
    rest(4)
    a.open_settings()
    rest(1)
    a.delete(made)


def fresh(a, number):
    a.delete(a.create(f"Fresh {number}"))


def two(a, number):
    made = a.create(f"Two {number}")
    a.window(made, 2)
    a.window(made, 2)
    rest(4)
    a.open_settings()
    rest(1)
    a.delete(made)


def closing(a, number):
    made = a.create(f"Closing {number}")
    if number % 2:
        a.window(made, 2)
    a.open_settings()
    rest(3)
    delay = (-0.15, 0.0, 0.03, 0.08, 0.15, 0.3, 0.6, 1.2)[number % 8]
    if delay < 0:
        a.close_settings()
        time.sleep(-delay)
    else:
        threading.Timer(delay, a.close_settings).start()
    a.delete(made)
    note(event="closing", delay=delay, left=len(a.settings()))


def quick(a, number):
    made = a.create(f"Quick {number}")
    for step in range(4):
        a.show(made if step % 2 == 0 else "default")
        a.close_settings() if step % 2 else a.open_settings()
        time.sleep(random.random())
    a.delete(made)


def tidy(a):
    for row in others(a)[4:]:
        a.delete(row)


def mixed(a, number):
    random.choice([make, switch, switch, rename, delete, pages, shown, fresh, two, closing, quick])(a, number)
    tidy(a) if number % 5 == 0 else None


PARTS = {"a": [make, switch], "b": [rename, delete], "c": [pages, shown], "d": [fresh, two], "e": [closing, quick], "f": [mixed]}
PARTS["all"] = [make, switch, rename, delete, pages, shown, fresh, two, closing, quick]


def step(case, number):
    if time.monotonic() - BEGAN > LIMIT:
        note(event="out of time", case=case.__name__, number=number)
        return False
    began = time.monotonic()
    try:
        a = app()
        a.fewer()
        if case not in (closing, quick):
            a.open_settings()
            rest(1)
        case(a, number)
        if number == 0:
            shot(case.__name__)
        rest(PAUSE * (random.uniform(0.2, 1) if case is mixed else 1))
        note(case=case.__name__, number=number, result="ok", took=round(time.monotonic() - began, 1), settings=len(a.settings()), windows=len(a.windows()))
    except Ended as code:
        note(case=case.__name__, number=number, result="ended", code=str(code))
        state["app"] = None
        time.sleep(15)
    except Exception as problem:
        note(case=case.__name__, number=number, result="problem", problem=repr(problem)[:600], where=traceback.format_exc()[-500:])
        if number == 0:
            shot(case.__name__ + "-problem")
    return True


def last():
    try:
        a = app()
        rest(max(PAUSE * 4, 20))
        note(event="before last", windows=[title for _, title in a.windows()], profiles=len(a("profiles.list")))
        handle = kernel32.OpenProcess(0x1FFFFF, False, a.process.pid)
        kernel32.CreateRemoteThread(handle, None, 0, kernel32.GetProcAddress(kernel32.GetModuleHandleW("ntdll.dll"), b"RtlInitUnicodeString"), 1, 0, None)
        a.process.wait(60)
        note(event="last", code=a.process.returncode)
    except Exception as problem:
        note(event="last", problem=repr(problem)[:400])
    time.sleep(20)
    note(event="folders", found=[str(x.relative_to(DATA)) for x in DATA.glob("**/reports/*")][:60])


subprocess.run([str(WORK / FILE), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"], check=True, timeout=600)
time.sleep(3)
subprocess.run(["taskkill", "/F", "/IM", "Ardia.exe"], capture_output=True, check=False)
time.sleep(2)
DATA.mkdir(parents=True)
(DATA / "session.json").write_text(json.dumps(session()), encoding="utf-8")
random.seed(f"{PART}{FILE}")
threading.Thread(target=collect, daemon=True).start()
note(event="begin", part=PART, count=COUNT, pause=PAUSE, version=FILE)
try:
    for case in PARTS[PART]:
        for number in range(COUNT):
            if not step(case, number):
                break
    last()
finally:
    subprocess.run(["taskkill", "/F", "/T", "/IM", "Ardia.exe"], capture_output=True, check=False)
    try:
        shutil.copyfile(DATA / "session.json", OUT / "session.json")
    except OSError:
        pass
note(event="end")
