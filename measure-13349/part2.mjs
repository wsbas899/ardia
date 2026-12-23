import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { App, HOME, OUT, coldProfileId, drop, linux, median, seed, serve, sleep } from "./lib.mjs";

const native = !linux;
const SLOW = +(process.env.W2_SLOW ?? 4000);
const WORK = coldProfileId(1);
const asked = [];
const NEXT = { a: ["b", true], b: ["c", false], c: ["d", false] };

const html = (id, next) => `<!doctype html><title>page ${id}</title><body style="margin:0;background:rgb(59,111,181);color:#fff;font:22px sans-serif">${next ? `<a href="/h?p=${next[0]}&from=${id}" ${next[1] ? "target=_blank" : ""} style="position:fixed;inset:0;color:#fff">page ${id}, a link everywhere</a>` : `page ${id}`}<script>
const say=(what)=>fetch("/seen?id=${id}&what="+what+"&t="+Date.now());
addEventListener("pageshow",()=>say(document.hidden?"hidden":"load"));document.addEventListener("visibilitychange",()=>{if(!document.hidden)say("shown")});</script>`;

const web = await serve((u, q, r) => {
  if (u.pathname === "/h") {
    const id = u.searchParams.get("p");
    r.writeHead(200, { "content-type": "text/html" }).end(html(id, NEXT[id]));
    return true;
  }
  if (u.pathname === "/slow") {
    const row = { at: Date.now(), answered: null, closed: null };
    asked.push(row);
    const timer = setTimeout(() => ((row.answered = Date.now()), r.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(html("slow"))), SLOW);
    r.on("close", () => (clearTimeout(timer), (row.closed = Date.now())));
    return true;
  }
  return false;
});

const tabs = async (app) => (await app.ctl.must("tabs.list", {})).tabs ?? (await app.ctl.must("tabs.list", {}));
const get = async (app, tab) => {
  const r = await app.ctl.call("tabs.get", { tab });
  return r.error ? null : r.result;
};
const key = (name) => ({ type: "key", key: name, native });
const path = (tab) => (tab?.url ? new URL(tab.url).pathname + new URL(tab.url).search.replace(/&from=.*/, "") : null);

async function until(what, read, timeout = 15_000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(50)) {
    const v = await read();
    if (v) return v;
  }
  throw new Error(`never: ${what}`);
}

async function template() {
  const dir = join(HOME, "template2");
  mkdirSync(dir, { recursive: true });
  seed(dir, web.origin, { settings: { newTabLinksOpenIn: "tab" } });
  const app = await new App("before", dir).launch(web);
  await sleep(+(process.env.W2_SETTLE ?? 12_000));
  await app.input(key("cmd-alt-right"));
  await until("the second profile", async () => (await app.profile()) === WORK);
  await sleep(6000);
  const cases = {};
  const written = new Map();
  const pageClick = async (tab) => {
    const r = await app.ctl.call("tabs.click", { tab, x: 300, y: 300 });
    if (r.error || !r.result?.clicked) console.log(`tabs.click: ${JSON.stringify(r.error ?? r.result).slice(0, 300)}`);
  };
  const middle = async () => {
    if (!linux) return app.input({ type: "click", x: 760, y: 420, native: true });
    const run = spawnSync("xdotool", ["mousemove", String(app.x + 760), String(app.y + 420), "sleep", "0.2", "click", "1"], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`xdotool: ${run.stderr}`);
  };
  const linkTab = async (name, pages) => {
    const opener = (await app.ctl.must("new_tab", { url: `${web.origin}/h?p=a&case=${name}` })).tab;
    await until("the opener", () => web.seen.some((s) => s.id === "a" && s.t > Date.now() - 15_000));
    await sleep(1500);
    const had = new Set((await tabs(app)).map((t) => t.id));
    const made = async () => (await tabs(app)).find((t) => !had.has(t.id));
    let child = null;
    const only = process.env.W2_CLICK;
    let how = "a real click on a link";
    if (!only || only === "real") {
      await middle();
      child = await until("the link's tab", made, 5000).catch(() => null);
    }
    if (!child && only !== "none") {
      how = "a click sent to the page";
      await pageClick(opener);
      child = await until("the link's tab", made, 5000).catch(() => null);
    }
    if (!child) {
      how = "a new tab whose opener is written into the saved session";
      child = { id: (await app.ctl.must("new_tab", { url: `${web.origin}/h?p=b&from=a` })).tab };
      written.set(child.id, opener);
      await until("page b", async () => path(await get(app, child.id)) === "/h?p=b");
    }
    console.log(`${name}: made by ${how}`);
    await app.ctl.must("activate_tab", { tab: child.id });
    await sleep(1500);
    for (const p of pages) {
      if (only === "real") await middle();
      else await app.ctl.must("tabs.navigate", { tab: child.id, url: `${web.origin}/h?p=${p}` });
      await until(`page ${p}`, async () => path(await get(app, child.id)) === `/h?p=${p}`);
      await sleep(1500);
    }
    const now = await get(app, child.id);
    console.log(`${name}: before quitting, opener ${now.opener === opener ? "kept" : now.opener}, back ${now.canGoBack}`);
    if (now.opener !== opener && only !== "real") written.set(child.id, opener);
    if ((!written.has(child.id) && now.opener !== opener) || now.canGoBack !== pages.length > 0) throw new Error(`${name}: opener ${now.opener} for ${opener}, back ${now.canGoBack}`);
    cases[name] = { tab: child.id, opener };
  };
  await linkTab("history", ["c", "d"]);
  await linkTab("plain", []);
  cases.slow = { tab: (await app.ctl.must("new_tab", { url: `${web.origin}/slow?n=1` })).tab };
  await sleep(SLOW + 2500);
  await app.input(key("cmd-alt-left"));
  await until("the first profile", async () => (await app.profile()) !== WORK);
  await sleep(4000);
  await app.quit();
  for (const name of readdirSync(dir)) if (/^profile-\d+\.json$|\.sock$|^Singleton/.test(name)) rmSync(join(dir, name), { force: true });
  const file = join(dir, "session.json");
  const session = JSON.parse(readFileSync(file, "utf8"));
  const saved = new Map((Array.isArray(session.tabs) ? session.tabs : Object.values(session.tabs)).map((t) => [t.id, t]));
  for (const name of ["history", "plain"]) { const t = saved.get(cases[name].tab); console.log(`${name}: saved opener ${t?.openerId}, link opener ${t?.linkOpenerId}, fields ${JSON.stringify(t)}`); }
  for (const [id, opener] of written) Object.assign(saved.get(id), { openerId: opener, linkOpenerId: opener });
  if (written.size) writeFileSync(file, JSON.stringify(session));
  for (const name of ["history", "plain"]) {
    const t = saved.get(cases[name].tab);
    if (t?.openerId !== cases[name].opener || t?.linkOpenerId !== cases[name].opener) throw new Error(`${name}: the saved tab has opener ${t?.openerId} and link opener ${t?.linkOpenerId}, not ${cases[name].opener}`);
  }
  writeFileSync(join(HOME, "cases.json"), JSON.stringify(cases));
  console.log("cases", JSON.stringify(cases));
  return cases;
}

function fresh(name, active) {
  const dir = join(HOME, "d", name);
  if (existsSync(dir)) throw new Error(`${dir} exists`);
  mkdirSync(join(HOME, "d"), { recursive: true });
  if (linux) cpSync(join(HOME, "template2"), dir, { recursive: true });
  else execFileSync("cp", ["-cR", join(HOME, "template2"), dir]);
  const file = join(dir, "session.json");
  const session = JSON.parse(readFileSync(file, "utf8"));
  session.windows[0].activeTabIds[WORK] = active;
  writeFileSync(file, JSON.stringify(session));
  return dir;
}

const probe = (app, tab) => app.ctl.call("tabs.getInterceptors", { tab }).then((r) => ({ at: Date.now(), page: !r.error, why: r.error?.message }));

async function pressed(app, tab, presses, delay) {
  const t = Date.now();
  const checks = [];
  const sends = [];
  if (delay === 0) {
    sends.push(app.call("input", { actions: [key("cmd-alt-right"), ...presses.map(key)] }));
  } else {
    sends.push(app.call("input", { actions: [key("cmd-alt-right")] }));
    await sleep(Math.max(0, t + delay - Date.now()));
    checks.push(probe(app, tab));
    sends.push(app.call("input", { actions: presses.map(key) }));
  }
  const pressAt = Date.now() - t;
  for (const s of await Promise.all(sends)) if (s.error) throw new Error(`input: ${s.error.message}`);
  const [check] = await Promise.all(checks);
  return { t, pressAt, pageBefore: check ? check.page : false };
}

async function one(kind, side, round, cases, options) {
  const which = { back1: "history", back2: "history", close: "plain", stop: "slow", page: options.tab ?? "history" }[kind];
  const { tab, opener } = cases[which];
  const name = `${kind}-${side}-${round}-${options.delay ?? 0}`;
  const dir = fresh(name, tab);
  const row = { kind, side, round, delay: options.delay ?? 0 };
  const app = new App(side, dir);
  try {
    await app.launch(web);
    await sleep(options.settle ?? 5000);
    const start = await get(app, tab);
    if (!start) throw new Error("the case's tab is missing");
    const urlBefore = start.url;
    const askedBefore = asked.length;
    if (kind === "page") {
      await app.input({ type: "move", x: 700, y: 420 });
      const t = Date.now();
      void app.call("input", { actions: [key("cmd-alt-right")] });
      let last = 0;
      for (const end = t + 8000; Date.now() < end; await sleep(4)) {
        const sent = Date.now();
        const p = await probe(app, tab);
        if (p.page) { Object.assign(row, { noPageUntil: last - t, pageBy: p.at - t, askedAt: sent - t }); break; }
        if (!/no page open/.test(p.why ?? "")) throw new Error(`the probe said ${p.why}`);
        last = p.at;
      }
      if (!Number.isFinite(row.pageBy)) throw new Error("no engine page after 8 s");
      row.ok = true;
    } else {
      Object.assign(row, await pressed(app, tab, kind === "stop" ? ["cmd-."] : kind === "back2" ? ["cmd-[", "cmd-["] : ["cmd-["], row.delay));
      await sleep(kind === "stop" ? SLOW + 2500 : 4500);
      const now = await get(app, tab);
      const list = await tabs(app);
      row.profile = await app.profile();
      if (row.profile !== WORK) throw new Error(`the switch did not happen: still in ${row.profile}`);
      const shown = list.find((x) => x.active)?.id;
      row.active = !shown ? "none" : shown === tab ? "tab" : shown === opener ? "opener" : "other";
      row.open = !!now;
      row.url = path(now);
      if (kind === "back1") row.ok = row.open && row.active === "tab" && row.url === "/h?p=c";
      if (kind === "back2") row.ok = row.open && row.active === "tab" && row.url === "/h?p=b";
      if (kind === "close") row.ok = !row.open && row.active === "opener";
      if (kind === "stop") {
        const mine = asked.slice(askedBefore);
        row.requests = mine.map((r) => ({ at: r.at - row.t, answered: !!r.answered, closed: r.closed ? r.closed - row.t : null }));
        row.loaded = mine.some((r) => r.answered) || web.seen.some((s) => s.id === "slow" && s.t > row.t);
        row.sameAddress = now?.url === urlBefore;
        row.loading = now?.loading;
        const before = web.seen.length;
        const reloadAt = asked.length;
        await app.input(key("cmd-r"));
        await sleep(SLOW + 2500);
        row.reloads = asked.length > reloadAt && web.seen.slice(before).some((s) => s.id === "slow");
        row.ok = !row.loaded && row.sameAddress && !row.loading && row.reloads;
      }
    }
  } catch (e) {
    row.problem = String(e.stack ?? e).slice(0, 600);
    if (!linux) spawnSync("screencapture", ["-x", join(OUT, `${name}.png`)], { timeout: 20_000 });
  }
  await app.quit();
  drop(dir);
  console.log(new Date().toISOString().slice(11, 19), JSON.stringify(row));
  return row;
}

const plan = JSON.parse(process.argv[2]);
mkdirSync(OUT, { recursive: true });
const rows = [];
try {
  const cases = await template();
  for (const { kinds, rounds, delays = [0], sides = ["before", "after"], ...options } of plan.work)
    for (let round = 0; round < rounds; round++)
      for (const kind of kinds) for (const delay of delays) for (const side of round % 2 ? [...sides].reverse() : sides) {
        if (plan.until && Date.now() > plan.until * 1000) { console.log("out of time, left out", kind, side, round, delay); continue; }
        rows.push(await one(kind, side, round, cases, { ...options, delay }));
        writeFileSync(join(OUT, "part2-rows.json"), JSON.stringify(rows));
      }
} finally {
  web.close();
}
const say = ["| Check | Side | Key pressed before the page existed | Done | As expected | Not as expected | Broken runs |", "|---|---|---|---:|---:|---:|---:|"];
for (const kind of ["back1", "back2", "close", "stop"]) for (const side of ["before", "after"]) for (const early of [true, false]) {
  const mine = rows.filter((r) => r.kind === kind && r.side === side && (r.pageBefore === false) === early && !r.problem);
  if (mine.length) say.push(`| ${kind} | ${side} | ${early ? "yes" : "no"} | ${mine.length} | ${mine.filter((r) => r.ok).length} | ${mine.filter((r) => !r.ok).length} | |`);
}
for (const side of ["before", "after"]) {
  const mine = rows.filter((r) => r.kind === "page" && r.side === side && r.ok);
  if (mine.length) say.push("", `${side}: input to engine page, n ${mine.length}: median ${median(mine.map((r) => r.pageBy)).toFixed(0)} ms, from ${Math.min(...mine.map((r) => r.pageBy))} to ${Math.max(...mine.map((r) => r.pageBy))}; last answer without a page, median ${median(mine.map((r) => r.noPageUntil)).toFixed(0)} ms`);
}
const pairs = rows.filter((r) => r.kind === "page" && r.side === "before" && r.ok).map((b) => rows.find((a) => a.kind === "page" && a.side === "after" && a.round === b.round && a.ok)?.pageBy - b.pageBy).filter(Number.isFinite);
if (pairs.length) say.push(`after minus before, ${pairs.length} pairs: median ${median(pairs).toFixed(0)} ms, from ${Math.min(...pairs)} to ${Math.max(...pairs)}`);
const broken = rows.filter((r) => r.problem);
say.push("", `broken runs: ${broken.length} of ${rows.length}`, ...broken.map((r) => `- ${r.kind} ${r.side} ${r.round}: ${r.problem.split("\n")[0]}`));
writeFileSync(join(OUT, "part2.md"), `${say.join("\n")}\n`);
console.log(say.join("\n"));
