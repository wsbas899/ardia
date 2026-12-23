import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { App, HOME, OUT, PROFILES, coldProfileId, dot, drop, fresh, linux, serve, sleep, template, traceOf } from "./lib.mjs";

const native = !linux;
const EDGE = { x: 1, y: 320 };
const AWAY = { x: 700, y: 420 };
const WAYS = ["click", "key", "swipe"];

async function go(app, way, from, to) {
  const forward = to > from;
  const t = Date.now();
  if (way === "click") await app.input({ type: "click", ...dot(app, to) });
  else if (way === "key") await app.input({ type: "key", key: forward ? "cmd-alt-right" : "cmd-alt-left", native });
  else {
    const sign = forward ? -1 : 1;
    const at = { type: "scroll", native, x: 120, y: 400 };
    const steps = [{ dx: 0, dy: 0, phase: "mayBegin" }, { dx: sign * 3, dy: 0, phase: "began" }, ...[6, 18, 40, 60, 66, 60, 46, 30].map((d) => ({ dx: sign * d, dy: 0, phase: "changed" })), { dx: 0, dy: 0, phase: "ended" }, ...Array.from({ length: 24 }, (_, i) => ({ dx: sign * 26 * 0.88 ** i, dy: 0, momentum: i ? "changed" : "began" })), { dx: 0, dy: 0, momentum: "ended" }];
    const begun = performance.now();
    const answers = [];
    for (const [k, s] of steps.entries()) {
      const wait = begun + k * 8.33 - performance.now();
      if (wait > 0) await sleep(wait);
      answers.push(app.call("input", { actions: [{ ...at, ...s }] }));
    }
    await Promise.all(answers);
  }
  return t;
}

async function step(app, web, row, act, rest = 1500) {
  const before = await app.health();
  await sleep(120);
  const n0 = web.seen.length;
  const cpu0 = Date.now();
  const t = await act();
  const mono = t + performance.now() - Date.now();
  await sleep(Math.max(0, t + rest - Date.now()));
  const after = await app.health();
  const page = web.seen[n0];
  return { ...row, t, mono, cpu0, page: page ? page.t - t : null, what: page?.what ?? null, draws: after.frame_count - before.frame_count, renderer: [before.renderer, after.renderer], visible: after.visible };
}

export async function switches(app, web, { round, laps = 2, rest = 1500, ways = WAYS }) {
  const rows = [];
  let on = 0;
  const one = async (way, to, first) => {
    const from = on;
    if (from === to) return;
    const row = await step(app, web, { way, from, to, first }, () => go(app, way, from, to), first ? 2600 : rest);
    const now = await app.profile();
    on = Array.from({ length: PROFILES }, (_, i) => coldProfileId(i)).indexOf(now);
    rows.push({ ...row, landed: on === to });
    if (on !== to) console.log("missed", way, from, to, now);
  };
  await app.input({ type: "move", ...AWAY });
  await sleep(300);
  for (let i = 1; i < PROFILES; i++) await one(ways[(round + i) % ways.length], i, true);
  for (let lap = 0; lap < laps; lap++)
    for (const way of ways) {
      for (let i = PROFILES - 2; i >= 0; i--) await one(way, i, false);
      for (let i = 1; i < PROFILES; i++) await one(way, i, false);
    }
  return rows;
}

export async function sidebar(app, web, { hovers = 5, toggles = 8 }) {
  const rows = [];
  await app.input({ type: "move", ...AWAY });
  await sleep(500);
  for (let i = 0; i < hovers; i++) {
    rows.push(await step(app, web, { way: "hover", show: true, first: i === 0 }, async () => { const t = Date.now(); await app.input({ type: "move", ...EDGE }); return t; }, 900));
    rows.push(await step(app, web, { way: "hover", show: false, first: i === 0 }, async () => { const t = Date.now(); await app.input({ type: "move", ...AWAY }); return t; }, 1100));
  }
  for (let i = 0; i < toggles; i++) rows.push(await step(app, web, { way: "cmd-s", show: i % 2 === 0, first: i < 2 }, async () => { const t = Date.now(); await app.input({ type: "key", key: "cmd-s", native }); return t; }, 1100));
  return rows;
}

const recorder = async (app, dir, movie) => {
  mkdirSync(dir, { recursive: true });
  const child = spawn(join(HOME, "rec"), [String(app.pid), dir, movie ? "movie" : "raw"], { stdio: ["pipe", "pipe", "inherit"] });
  let text = "";
  child.stdout.on("data", (d) => (text += d));
  for (const end = Date.now() + 20_000; !text.includes("ready"); await sleep(20)) if (Date.now() > end || child.exitCode !== null) throw new Error(`the recorder didn't start: ${text}`);
  return async () => {
    child.stdin.end("stop\n");
    for (const end = Date.now() + 20_000; child.exitCode === null && Date.now() < end; ) await sleep(50);
    if (child.exitCode !== 0) throw new Error(`the recorder ended with ${child.exitCode}: ${text}`);
  };
};

const still = (app, file) => {
  const run = spawnSync(join(HOME, "acperf"), ["windows", String(app.pid)], { encoding: "utf8" });
  const window = JSON.parse(run.stdout).filter((w) => w.w >= 600 && w.h >= 400)[0];
  if (!window) throw new Error("no window to picture");
  const shot = spawnSync("screencapture", ["-x", "-o", `-l${window.id}`, file], { timeout: 20_000 });
  if (shot.status !== 0) throw new Error("screencapture failed");
};

async function once(kind, side, round, web, options = {}) {
  const name = `${kind}-${side}-${round}${options.appearance ? `-${options.appearance}` : ""}`;
  const hidden = kind.includes("sidebar") || kind === "glass" || options.hidden;
  const dir = fresh(name, web, { hidden, appearance: options.appearance });
  const env = { ...options.env };
  if (kind === "switch" || kind === "sidebar") env.ARDIA_PROFILE = "trace";
  const result = { kind, side, round, ...options, at: Date.now() };
  const out = join(OUT, name);
  mkdirSync(out, { recursive: true });
  const app = new App(side, dir, { env, log: join(out, "app.log") });
  try {
    await app.launch(web);
    result.launchMs = app.shownAt - app.openedAt;
    result.window = [app.x, app.y, app.w, app.h];
    await sleep(options.settle ?? 7000);
    result.health = await app.health();
    if (!result.health?.visible) throw new Error("the window isn't visible");
    if (kind === "switch" || kind === "sidebar") {
      await app.sync();
      result.rows = kind === "switch" ? await switches(app, web, { round, laps: options.laps ?? 1, ways: options.ways }) : await sidebar(app, web, {});
      await app.sync();
    } else if (kind === "filmswitch" || kind === "filmsidebar") {
      const stop = await recorder(app, out, options.movie);
      await sleep(400);
      result.rows = kind === "filmswitch" ? await switches(app, web, { round, laps: options.laps ?? 1, ways: options.ways }) : await sidebar(app, web, { hovers: 3, toggles: 6 });
      await stop();
    } else if (kind === "still") {
      await app.input({ type: "move", ...AWAY });
      await sleep(900);
      still(app, join(out, "open.png"));
      await app.input({ type: "key", key: "cmd-s", native });
      await sleep(1600);
      still(app, join(out, "hidden.png"));
      await app.input({ type: "move", ...EDGE });
      await sleep(1600);
      still(app, join(out, "peek.png"));
      await app.input({ type: "move", ...AWAY });
      await sleep(1300);
      still(app, join(out, "hidden-again.png"));
      await app.input({ type: "key", key: "cmd-s", native });
      await sleep(1600);
      still(app, join(out, "open-again.png"));
    } else if (kind === "cpu") {
      result.usage = [];
      const mark = (what) => result.usage.push({ what, at: Date.now(), rows: app.usage() });
      for (let i = 1; i < PROFILES; i++) (await go(app, "click", i - 1, i), await sleep(2500));
      await app.input({ type: "move", ...AWAY });
      await sleep(3000);
      mark("start");
      await sleep(10_000);
      mark("idle");
      let on = PROFILES - 1;
      let sign = -1;
      for (const way of WAYS) {
        for (let i = 0; i < 18; i++) {
          if (on + sign < 0 || on + sign >= PROFILES) sign = -sign;
          await go(app, way, on, on + sign);
          on += sign;
          await sleep(750);
        }
        mark(way);
        const now = await app.profile();
        if (now !== coldProfileId(on)) throw new Error(`cpu: after ${way} on ${now}, not ${coldProfileId(on)}`);
      }
      await app.input({ type: "move", ...AWAY });
      for (let i = 0; i < 18; i++) (await app.input({ type: "key", key: "cmd-s", native }), await sleep(800));
      mark("cmd-s");
      await app.input({ type: "key", key: "cmd-s", native });
      await sleep(1500);
      mark("between");
      for (let i = 0; i < 9; i++) (await app.input({ type: "move", ...EDGE }), await sleep(700), await app.input({ type: "move", ...AWAY }), await sleep(900));
      mark("hover");
      await app.input({ type: "key", key: "cmd-s", native });
      await sleep(3000);
      const foot = (what) => {
        const text = spawnSync("footprint", ["-p", String(app.pid)], { encoding: "utf8", timeout: 15_000 });
        (result.memory ??= []).push({ what, ms: 0, footprintMB: app.usage().filter((p) => p.kind === "browser" || p.kind === "gpu-process"), lines: `${text.stdout}${text.stderr}`.split("\n").filter((l) => /IOSurface|IOAccel|phys_footprint|TOTAL|Footprint|error/i.test(l)).slice(0, 12) });
      };
      foot("rest");
      let sliding = true;
      const slides = (async () => {
        while (sliding) {
          if (on + sign < 0 || on + sign >= PROFILES) sign = -sign;
          await go(app, "click", on, on + sign);
          on += sign;
          await sleep(230);
        }
      })();
      for (let i = 0; i < 24; i++) {
        await sleep(110);
        (result.slideMB ??= []).push(app.usage().filter((p) => p.kind === "browser").map((p) => p.footprintMB)[0]);
      }
      foot("sliding");
      sliding = false;
      await slides;
      await sleep(4000);
      foot("rest again");
    } else if (kind === "glass") {
      await sleep(500);
      await app.input({ type: "move", ...AWAY });
      await sleep(300);
      result.hoverAt = Date.now();
      await app.input({ type: "move", ...EDGE });
      await sleep(1200);
    }
  } catch (e) {
    result.problem = String(e.stack ?? e);
    console.log("PROBLEM", name, result.problem.slice(0, 700));
    if (!linux) spawnSync("screencapture", ["-x", join(out, "problem.png")], { timeout: 20_000 });
  }
  result.sent = app.sent;
  await app.quit();
  if (env.ARDIA_PROFILE) {
    const events = traceOf(dir);
    if (events) writeFileSync(join(out, "trace.json"), JSON.stringify(events.filter((e) => /^(frame\.main|control\.request|stall|main)/.test(e.name)).map((e) => [e.name, e.ts / 1000, e.dur / 1000])));
    else result.problem ??= "no trace";
  }
  writeFileSync(join(out, "result.json"), JSON.stringify(result));
  drop(dir);
  console.log(new Date().toISOString().slice(11, 19), name, result.problem ? "FAILED" : "ok", `${Math.round((Date.now() - result.at) / 1000)}s`, result.rows ? `${result.rows.filter((r) => r.landed !== false).length}/${result.rows.length} steps` : "");
  return !result.problem;
}

const plan = JSON.parse(process.argv[2]);
const web = await serve();
let bad = 0;
try {
  mkdirSync(OUT, { recursive: true });
  if (plan.template !== false) await template(web);
  const until = plan.until ? plan.until * 1000 : Infinity;
  for (const { kinds, rounds, first = 0, ...options } of plan.work)
    for (let round = first; round < first + rounds; round++)
      for (const kind of kinds)
        for (const side of round % 2 ? ["after", "before"] : ["before", "after"]) {
          if (plan.sides && !plan.sides.includes(side)) continue;
          if (Date.now() > until) { console.log("out of time, left out", kind, side, round); continue; }
          const env = { ...options.env };
          if (kind === "glass") Object.assign(env, { DYLD_INSERT_LIBRARIES: join(HOME, "glass.dylib"), W2_GLASS_LOG: join(OUT, `glass-${side}-${round}.log`) });
          if (!(await once(kind, side, round, web, { ...options, env }))) bad++;
        }
} finally {
  web.close();
}
console.log("bad runs:", bad);
process.exit(bad ? 1 : 0);
