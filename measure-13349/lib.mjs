import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { GpuiControl, gpuiOps, readyForGpui, writeGpuiAccess } from "../scripts/benchmarks/desktop/gpui-driver.mjs";
import { coldProfilesSeed, coldProfileId } from "../scripts/benchmarks/desktop/cold-profiles.mjs";
import { kindOf, launchedTree, processRows } from "../scripts/benchmarks/desktop/processes.mjs";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const PROFILES = 4;
export const TABS = 24;
export const SIDEBAR = 240;
export const PAGE_COLORS = [[58, 143, 92], [59, 111, 181], [181, 121, 59], [138, 79, 176]];
export const linux = process.platform === "linux";
export const HOME = join(homedir(), "w2");
export const APPS = process.env.W2_APPS ?? join(HOME, "apps");
export const OUT = process.env.W2_OUT ?? join(process.cwd(), "w2-out");

export const median = (xs) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

export async function serve(extra) {
  const seen = [];
  const page = (id) => {
    const p = +(/cold-(\d+)/.exec(id)?.[1] ?? 0);
    return `<!doctype html><title>${id}</title><body style="margin:0;background:rgb(${PAGE_COLORS[p % 4]});font:20px sans-serif;color:#fff"><h1 style="margin:24px 40px;font-size:22px">Page ${p + 1}</h1><script>
const say=(what)=>requestAnimationFrame(()=>requestAnimationFrame(()=>fetch("/seen?id=${id}&what="+what+"&t="+Date.now())));
if(!document.hidden)say("load");document.addEventListener("visibilitychange",()=>{if(!document.hidden)say("shown")});</script>`;
  };
  const server = createServer((q, r) => {
    const u = new URL(q.url, "http://x");
    if (u.pathname === "/seen") {
      seen.push({ id: u.searchParams.get("id"), what: u.searchParams.get("what"), t: +u.searchParams.get("t") });
      return r.writeHead(204).end();
    }
    if (u.pathname === "/icon") return r.writeHead(200, { "content-type": "image/svg+xml" }).end(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="7" fill="hsl(${(+u.search.slice(1) * 47) % 360} 70% 50%)"/></svg>`);
    const more = extra?.(u, q, r);
    if (more) return;
    if (u.pathname !== "/static") return r.writeHead(404).end();
    r.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(page(u.searchParams.get("id")));
  });
  await new Promise((ok) => server.listen(+(process.env.W2_PORT ?? 9476), "127.0.0.1", ok));
  return { seen, origin: `http://127.0.0.1:${server.address().port}`, close: () => (server.closeAllConnections(), server.close()) };
}

export function seed(dir, origin, { hidden = false, appearance = "light", settings = {} } = {}) {
  const session = coldProfilesSeed(origin, PROFILES, TABS, {
    searchSuggestions: false, sendDiagnostics: false, cliControl: true, warnBeforeQuitting: false, tabLayout: "sidebar", addressBar: "sidebar",
    sidebarWidth: SIDEBAR, appearance, autoHideTabs: hidden, ...settings,
  });
  session.windows[0].frame = [60, 40, 1280, 800];
  const hues = [[0.89, 0.65, 0.31], [0.2, 0.55, 0.9], [0.3, 0.75, 0.45], [0.75, 0.35, 0.8]];
  Object.values(session.profiles).forEach((p, i) => {
    const [r, g, b] = hues[i % 4];
    p.theme = { angle: 5, grain: 0, intensity: 0.82, mode: "auto", texture: "grain", translucency: 0, stops: [[r, g, b, 0.3, 0.3], [g, b, r, 0.8, 0.8]].map(([r, g, b, x, y]) => ({ color: { r, g, b, a: 1 }, x, y })) };
  });
  const by = {};
  session.tabs.forEach((t, i) => {
    const k = (by[t.profileId] = (by[t.profileId] ?? -1) + 1);
    t.title = [`${k + 3} notes about gardens and rain`, `Train times, line ${k + 11}`, `Recipe ${k + 2}: bread, oil and salt`, `Old maps of towns, sheet ${k + 21}`][Object.keys(session.profiles).indexOf(t.profileId) % 4];
    t.favicon = `${origin}/icon?${i}`;
  });
  writeFileSync(join(dir, "session.json"), JSON.stringify(session));
  writeFileSync(join(dir, "onboarding.json"), JSON.stringify({ version: 1, completedAt: 1 }));
  writeFileSync(join(dir, "telemetry.json"), JSON.stringify({ sharing: false, installId: null, decidedAt: 1, askDoneAt: 1 }));
  if (linux) return;
  readyForGpui(dir);
}

export class App {
  constructor(side, dir, { env = {}, log } = {}) {
    Object.assign(this, { side, dir, env, log, bundle: join(APPS, side, "Ardia.app"), sent: [] });
  }
  async launch(web) {
    const env = { ARDIA_DATA_DIR: this.dir, ARDIA_TEST_INPUT: "1", ...this.env };
    const args = ["--no-onboarding", "--disable-features=MediaRouter", "--mute-audio", "--use-mock-keychain", "--password-store=basic"];
    const n0 = web.seen.length;
    this.openedAt = Date.now();
    if (linux) {
      const child = spawn(join(APPS, this.side, "bin/ardia"), [...args, "--ozone-platform=x11", "--no-sandbox"], { env: { ...process.env, ...env }, stdio: "ignore", detached: true });
      child.unref();
      this.pid = child.pid;
    } else {
      execFileSync("open", ["-n", ...Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]), ...(this.log ? ["--stdout", this.log, "--stderr", this.log] : []), this.bundle, "--args", ...args]);
    }
    this.ctl = await GpuiControl.open(this.dir, { timeoutMs: 60_000 });
    if (!linux) this.pid = processRows().find((p) => p.command.startsWith(`${this.bundle}/Contents/MacOS/ardia`) && !p.command.includes("--type="))?.pid;
    if (!this.pid) throw new Error("the app has no process");
    for (const end = Date.now() + 40_000; web.seen.length === n0; await sleep(30)) if (Date.now() > end) throw new Error("the first page never showed");
    this.shownAt = Date.now();
    this.window = (await gpuiOps.focusedWindow(this.ctl)).id;
    const g = await this.ctl.must("windows.geometry", { window: this.window });
    [this.x, this.y, this.w, this.h] = g.frame;
    return this;
  }
  call(method, params) {
    this.sent.push(performance.now());
    const given = linux && params?.actions ? { ...params, actions: params.actions.map((x) => (x.key ? { ...x, key: x.key.replaceAll("cmd-", "ctrl-") } : x)) } : params;
    return this.ctl.call(method, given);
  }
  async input(...actions) {
    const r = await this.call("input", { actions });
    if (r.error) throw new Error(`input: ${r.error.message}`);
  }
  profile() {
    return gpuiOps.windowProfile(this.ctl);
  }
  async health() {
    const d = await this.ctl.must("debug.windows", {});
    return d.windows.find((w) => w.category === "main");
  }
  async sync() {
    for (const gap of [37, 61, 43, 97, 53, 71, 29, 83]) {
      await this.call("status", {});
      await sleep(gap);
    }
  }
  tree() {
    return launchedTree(this.pid, this.bundle);
  }
  usage() {
    const rows = this.tree();
    const text = spawnSync(join(HOME, "acperf"), ["rusage", ...rows.map((p) => String(p.pid))], { encoding: "utf8" }).stdout;
    const by = new Map(text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.pid, r]));
    return rows.filter((p) => by.has(p.pid)).map((p) => ({ kind: kindOf(p.command), pid: p.pid, cpuMs: by.get(p.pid).cpuNs / 1e6, footprintMB: by.get(p.pid).footprint / 1048576 }));
  }
  async quit() {
    const pid = this.pid;
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    if (this.ctl) await this.ctl.call("quit", {}, 3000);
    this.ctl?.close();
    if (!pid) return;
    for (const end = Date.now() + 12_000; alive() && Date.now() < end; ) await sleep(100);
    if (alive()) {
      console.log(`${this.side}: did not quit by itself, stopped`);
      process.kill(pid, "SIGKILL");
    }
    await sleep(800);
  }
}

export const dot = (app, index) => {
  const map = JSON.parse(readFileSync(join(HOME, "dots.json"), "utf8"));
  return { x: map.x[index], y: app.h - 22 };
};

export async function template(web, side = "before") {
  const dir = join(HOME, "template");
  mkdirSync(dir, { recursive: true });
  seed(dir, web.origin);
  const app = await new App(side, dir).launch(web);
  await sleep(+(process.env.W2_SETTLE ?? 15_000));
  for (let i = 1; i < PROFILES; i++) {
    await app.input({ type: "key", key: "cmd-alt-right", native: !linux });
    await sleep(+(process.env.W2_VISIT ?? 9_000));
    console.log("template: opened", await app.profile());
  }
  const hits = [];
  for (let x = 30; x <= SIDEBAR - 30; x += 4) {
    await app.input({ type: "click", x, y: app.h - 22 });
    await sleep(420);
    hits.push([x, await app.profile()]);
  }
  const starts = [];
  let on = coldProfileId(PROFILES - 1);
  for (const [x, p] of hits) if (p !== on) (starts[Array.from({ length: PROFILES }, (_, i) => coldProfileId(i)).indexOf(p)] ??= x), (on = p);
  const pitch = median(starts.slice(1).map((v, i) => v - starts[i]));
  const x = starts.map((v) => Math.round(v + pitch / 2 - 2));
  console.log("dots:", JSON.stringify({ hits, starts, pitch, x, size: [app.w, app.h] }));
  for (let i = PROFILES - 1; i >= 0; i--) {
    await app.input({ type: "click", x: x[i], y: app.h - 22 });
    await sleep(900);
    const now = await app.profile();
    if (now !== coldProfileId(i)) throw new Error(`dot ${i} at ${x[i]} led to ${now}`);
  }
  if (x.length !== PROFILES || !x.every(Number.isFinite)) throw new Error("the profile dots were not found");
  writeFileSync(join(HOME, "dots.json"), JSON.stringify({ x }));
  await sleep(2000);
  await app.quit();
  for (const name of readdirSync(dir)) if (/^profile-\d+\.json$|\.sock$|^Singleton/.test(name)) rmSync(join(dir, name), { force: true });
  return dir;
}

export function fresh(name, web, options) {
  const dir = join(HOME, "d", name);
  if (existsSync(dir)) throw new Error(`${dir} exists`);
  mkdirSync(join(HOME, "d"), { recursive: true });
  if (linux) cpSync(join(HOME, "template"), dir, { recursive: true });
  else execFileSync("cp", ["-cR", join(HOME, "template"), dir]);
  seed(dir, web.origin, options);
  return dir;
}

export const drop = (dir) => {
  if (!dir.startsWith(join(HOME, "d") + "/")) throw new Error(`not mine: ${dir}`);
  rmSync(dir, { recursive: true, force: true });
};

export const traceOf = (dir) => {
  const file = readdirSync(dir).filter((n) => /^profile-\d+\.json$/.test(n)).sort().at(-1);
  return file ? JSON.parse(readFileSync(join(dir, file), "utf8")).traceEvents : null;
};

export { coldProfileId, writeGpuiAccess };
