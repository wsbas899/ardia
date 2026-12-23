import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PAGE_COLORS = [[58, 143, 92], [59, 111, 181], [181, 121, 59], [138, 79, 176]];
export const quantile = (xs, q) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const at = (s.length - 1) * q, lo = Math.floor(at);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (at - lo);
};
const median = (xs) => quantile(xs, 0.5);

export function clockOffset(sent, received) {
  let best = { hits: -1, offset: NaN };
  const has = (t) => {
    let lo = 0, hi = received.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (received[mid] < t - 4) lo = mid + 1; else hi = mid; }
    return received[lo] <= t + 4;
  };
  for (const r of received) {
    for (const s of [sent[0], sent[3], sent.at(-1)]) {
      const offset = r - s;
      const hits = sent.reduce((n, t) => n + has(t + offset), 0);
      if (hits > best.hits) best = { hits, offset };
    }
  }
  return { ...best, of: sent.length };
}

export const slideMs = (row) => (row.way === "swipe" ? 700 : row.to !== undefined ? 450 : 600);

export function burst(frames, from, until, still = 120, cap = Infinity) {
  const f = frames.filter((t) => t >= from && t < until);
  if (!f.length) return null;
  const run = [f[0]];
  for (const t of f.slice(1)) {
    if (run.length > 1 && t - run.at(-1) > still) break;
    run.push(t);
    if (t - from > cap) break;
  }
  const gaps = run.slice(1).map((t, i) => t - run[i]);
  const span = run.at(-1) - run[0];
  return { wait: f[0] - from, until: run.at(-1), draws: run.length, rate: span > 0 ? ((run.length - 1) / span) * 1000 : NaN, longest: gaps.length ? Math.max(...gaps) : NaN, late: gaps.filter((g) => g > 25).length, span };
}

export function traceRows(result, events) {
  const received = events.filter((e) => e[0] === "control.request").map((e) => e[1]).sort((a, b) => a - b);
  const main = events.filter((e) => e[0] === "frame.main").sort((a, b) => a[1] - b[1]);
  const clock = clockOffset(result.sent, received);
  const rows = result.rows.map((row, i) => {
    const guess = (row.mono ?? row.t) + clock.offset;
    const from = received.filter((r) => Math.abs(r - guess) < 12).sort((a, b) => Math.abs(a - guess) - Math.abs(b - guess))[0] ?? guess;
    const until = i + 1 < result.rows.length ? (result.rows[i + 1].mono ?? result.rows[i + 1].t) + clock.offset - 60 : from + 1500;
    const move = burst(main.map((e) => e[1]), from, Math.min(until, from + 1500), 120, slideMs(row));
    const work = main.filter((e) => move && e[1] >= from && e[1] <= move.until).map((e) => e[2]);
    return { ...row, ...move, work: median(work), workMax: work.length ? Math.max(...work) : NaN };
  });
  return { clock, rows };
}

export class Film {
  constructor(dir) {
    const meta = JSON.parse(readFileSync(join(dir, "frames.json"), "utf8"));
    this.raw = readFileSync(join(dir, "frames.bin"));
    this.scale = meta.scale;
    this.lost = meta.lost;
    this.times = meta.frames.map((f) => f.t);
    this.parts = {};
    let at = 0;
    for (const p of meta.parts) (this.parts[p.name] = { ...p, at }), (at += p.w * p.h * 4);
    this.size = at;
    if (this.raw.length !== at * this.times.length) throw new Error(`frames.bin has ${this.raw.length} bytes, not ${at * this.times.length}`);
  }
  part(i, name) {
    const p = this.parts[name];
    return this.raw.subarray(i * this.size + p.at, i * this.size + p.at + p.w * p.h * 4);
  }
  changed(i, j, name, least = 12) {
    const a = this.part(i, name), b = this.part(j, name);
    let n = 0;
    for (let k = 0; k < a.length; k += 4) if (Math.abs(a[k] - b[k]) > least || Math.abs(a[k + 1] - b[k + 1]) > least || Math.abs(a[k + 2] - b[k + 2]) > least) n++;
    return n / (a.length / 4);
  }
  edge(i) {
    const s = this.part(i, "strip"), w = this.parts.strip.w;
    const is = (x) => PAGE_COLORS.some(([r, g, b]) => Math.abs(s[x * 4 + 2] - r) < 14 && Math.abs(s[x * 4 + 1] - g) < 14 && Math.abs(s[x * 4] - b) < 14);
    for (let x = 0, run = 0; x < w; x++) {
      run = is(x) ? run + 1 : 0;
      if (run === 24) return (x - 23) / this.scale;
    }
    return NaN;
  }
  red(i) {
    const p = this.parts.top, b = this.part(i, "top");
    const limit = 44 * this.scale;
    let most = 0, sum = 0, xs = 0, ys = 0;
    for (let y = 0; y < Math.min(p.h, limit); y++)
      for (let x = 0; x < p.w; x++) {
        const k = (y * p.w + x) * 4;
        const v = b[k + 2] - (b[k + 1] + b[k]) / 2;
        if (v > most) most = v;
        if (v > 90) (sum += v), (xs += v * x), (ys += v * y);
      }
    return { most, x: sum ? xs / sum / this.scale : NaN, y: sum ? ys / sum / this.scale : NaN };
  }
  pixel(i, x, y) {
    const p = this.parts.top, b = this.part(i, "top"), k = (Math.round(y * this.scale) * p.w + Math.round(x * this.scale)) * 4;
    return [b[k + 2], b[k + 1], b[k]];
  }
  marks(i) {
    this.known ??= new Map();
    if (this.known.has(i)) return this.known.get(i);
    const p = this.parts.list, s = this.part(i, "list"), out = new Uint8Array(p.w * p.h);
    for (let y = 0; y < p.h; y++) for (let x = 1; x < p.w; x++) {
      const k = (y * p.w + x) * 4;
      out[y * p.w + x] = Math.abs(s[k + 1] - s[k - 3]) > 24 || Math.abs(s[k] - s[k - 4]) > 24 || Math.abs(s[k + 2] - s[k - 2]) > 24 ? 1 : 0;
    }
    this.known.set(i, out);
    return out;
  }
  shift(ref, i, forward) {
    const p = this.parts.list, a = this.marks(ref), b = this.marks(i);
    const limit = p.w - 50 * this.scale;
    let best = { cost: Infinity, dx: 0 };
    for (let dx = 0; dx <= limit; dx++) {
      let cost = 0, n = 0;
      for (let y = 0; y < p.h; y++)
        for (let x = dx; x < p.w; x++) {
          const from = y * p.w + (forward ? x : p.w - 1 - x), to = y * p.w + (forward ? x - dx : p.w - 1 - x + dx);
          if (!a[from] && !b[to]) continue;
          cost += a[from] ^ b[to];
          n++;
        }
      if (n > 40 && cost / n < best.cost) best = { cost: cost / n, dx };
    }
    return { dx: best.dx / this.scale, cost: best.cost };
  }
  travelled(ref, i, end, forward, width) {
    const left = this.shift(ref, i, forward), right = this.shift(end, i, !forward);
    if (Math.min(left.cost, right.cost) > 0.45) return NaN;
    return left.cost <= right.cost ? left.dx : width - right.dx;
  }
}

export function filmRows(result, film) {
  return result.rows.map((row, r) => {
    const until = Math.min(row.t + 1500, r + 1 < result.rows.length ? result.rows[r + 1].t : Infinity);
    let ref = -1;
    while (ref + 1 < film.times.length && film.times[ref + 1] <= row.t) ref++;
    if (ref < 0) return { ...row, problem: "no picture before it" };
    const inside = [];
    for (let i = ref + 1; i < film.times.length && film.times[i] < until; i++) inside.push(i);
    const steps = inside.filter((i) => film.changed(i, i - 1, "list") > 0.004);
    const firstIn = steps.find((i) => film.changed(i, ref, "list") > 0.004);
    if (firstIn === undefined) return { ...row, problem: "nothing moved" };
    const run = [firstIn];
    for (const i of steps) if (i > firstIn && film.times[i] - film.times[run.at(-1)] < 130 && film.times[run.at(-1)] - row.t < slideMs(row)) run.push(i);
    const t = run.map((i) => film.times[i]);
    const gaps = t.slice(1).map((v, i) => v - t[i]);
    const span = t.at(-1) - t[0];
    const series = [ref, ...run].map((i) => { const red = film.red(i); return [Math.round((film.times[i] - row.t) * 10) / 10, film.edge(i), red.most, red.x, red.y]; });
    const out = { ...row, wait: t[0] - row.t, pictures: run.length, rate: span ? ((run.length - 1) / span) * 1000 : NaN, longest: gaps.length ? Math.max(...gaps) : NaN, late: gaps.filter((g) => g > 25).length, span, series };
    if (row.to !== undefined) {
      const at = run.slice(0, 8).map((i) => film.travelled(ref, i, inside.at(-1), row.to > row.from, 240));
      out.firstStep = at[0];
      out.shifts = at;
      const rest = film.red(ref);
      if (Number.isFinite(rest.x)) out.buttons = run.map((i) => [0, 20, 40].map((dx) => film.pixel(i, rest.x + dx, rest.y)));
      if (Number.isFinite(rest.x)) out.buttonsRest = [0, 20, 40].map((dx) => film.pixel(ref, rest.x + dx, rest.y));
    }
    return out;
  });
}

const groupOf = (r) => (r.to !== undefined ? `${r.way}, ${r.first ? "first switch" : "repeated"}` : `${r.way} ${r.show ? "shows" : "hides"}, ${r.first ? "first" : "later"}`);

export function leaning(data) {
  const rows = data.filter((r) => r.pairs.length >= 5).map((r) => {
    const lower = r.pairs.filter((x) => x < -1e-6).length, higher = r.pairs.filter((x) => x > 1e-6).length;
    return { ...r, lower, higher, n: r.pairs.length };
  });
  const chance = (n, least) => {
    let c = 1, sum = 0;
    for (let k = 0; k <= n; k++) { if (k >= least) sum += c; c = (c * (n - k)) / (k + 1); }
    return Math.min(1, (2 * sum) / 2 ** n);
  };
  const least = (n) => Math.ceil(n * 0.8);
  const found = rows.filter((r) => Math.max(r.lower, r.higher) >= least(r.n));
  const expected = rows.reduce((sum, r) => sum + chance(r.n, least(r.n)), 0);
  const f = (v) => (Math.abs(v) < 10 ? v.toFixed(1) : v.toFixed(0));
  return [`Rows where at least 8 of 10 pairs point the same way, whatever their size: ${found.length} of ${rows.length}. Chance alone would give about ${expected.toFixed(0)}, if the rows were independent.`, "", ...found.map((r) => `- ${r.name}: ${r.label}, ${r.before.toFixed(1)} before, ${r.after.toFixed(1)} after, pair difference ${median(r.pairs) > 0 ? "+" : ""}${f(median(r.pairs))}, ${Math.max(r.lower, r.higher)} of ${r.n} pairs ${r.lower > r.higher ? "lower" : "higher"}`)].join("\n");
}

export function compare(runs, keys) {
  const groups = new Map();
  for (const run of runs) for (const row of run.rows) {
    if (row.problem || row.landed === false) continue;
    const g = groupOf(row);
    if (!groups.has(g)) groups.set(g, { before: new Map(), after: new Map() });
    const side = groups.get(g)[run.side];
    const pair = `${run.kind}-${run.round}-${run.appearance ?? ""}`;
    side.set(pair, [...(side.get(pair) ?? []), row]);
  }
  const lines = ["| Input | Measure | n | Before: median (middle half) | After: median (middle half) | Pair difference: median (range) | Pairs lower / higher | Reading |", "|---|---|---:|---:|---:|---:|---:|---|"];
  const data = [];
  for (const [name, g] of [...groups].sort()) for (const [key, label, digits, better] of keys) {
    const pool = (side) => [...g[side].values()].flat().map((r) => r[key]).filter((v) => typeof v === "number" && Number.isFinite(v));
    const b = pool("before"), a = pool("after");
    if (!b.length || !a.length) continue;
    const pairs = [...g.before.keys()].filter((r) => g.after.has(r)).map((r) => median(g.after.get(r).map((x) => x[key] ?? NaN)) - median(g.before.get(r).map((x) => x[key] ?? NaN))).filter(Number.isFinite);
    const d = median(pairs), lower = pairs.filter((x) => x < 0).length, higher = pairs.filter((x) => x > 0).length;
    const levels = [...g.before.values()].map((rows) => median(rows.map((x) => x[key] ?? NaN))).filter(Number.isFinite);
    const noise = quantile(levels, 0.75) - quantile(levels, 0.25);
    const oneWay = pairs.length >= 5 && Math.max(lower, higher) >= pairs.length - Math.floor(pairs.length / 8);
    const reading = pairs.length < 5 ? "too few pairs" : oneWay && Math.abs(d) > noise ? (better === "none" ? "differs" : (d < 0) === (better === "low") ? "after is better" : "after is worse") : "no bigger than the noise";
    const f = (v) => (Number.isFinite(v) ? v.toFixed(digits) : "–");
    lines.push(`| ${name} | ${label} | ${b.length}/${a.length} | ${f(median(b))} (${f(quantile(b, 0.25))}–${f(quantile(b, 0.75))}) | ${f(median(a))} (${f(quantile(a, 0.25))}–${f(quantile(a, 0.75))}) | ${d > 0 ? "+" : ""}${f(d)} (${f(Math.min(...pairs))} to ${f(Math.max(...pairs))}) | ${lower} / ${higher} | ${reading} |`);
    data.push({ name, key, label, before: median(b), after: median(a), pairs, noise, reading });
  }
  return { table: lines.join("\n"), data };
}

export function cpuTable(runs) {
  const totals = (run) => {
    const out = {};
    for (let i = 1; i < run.usage.length; i++) {
      const was = new Map(run.usage[i - 1].rows.map((r) => [r.pid, r.cpuMs]));
      const sum = (kind) => run.usage[i].rows.filter((r) => !kind || r.kind === kind).reduce((n, r) => n + r.cpuMs - (was.get(r.pid) ?? 0), 0);
      out[run.usage[i].what] = { all: sum(), app: sum("browser"), gpu: sum("gpu-process"), wall: run.usage[i].at - run.usage[i - 1].at };
    }
    return out;
  };
  const by = { before: new Map(), after: new Map() };
  for (const run of runs) by[run.side].set(run.round, totals(run));
  const lines = ["| 18 transitions by | CPU of | Before, ms | After, ms | Pair difference: median (range) |", "|---|---|---:|---:|---:|"];
  const what = [...by.before.values()][0] ? Object.keys([...by.before.values()][0]) : [];
  for (const w of what.filter((x) => x !== "between")) for (const [k, label] of [["all", "all processes"], ["app", "main process"], ["gpu", "GPU process"]]) {
    const v = (side) => [...by[side].values()].map((t) => t[w]?.[k] ?? NaN);
    const pairs = [...by.before.keys()].filter((r) => by.after.has(r)).map((r) => by.after.get(r)[w][k] - by.before.get(r)[w][k]);
    lines.push(`| ${w} | ${label} | ${median(v("before")).toFixed(0)} | ${median(v("after")).toFixed(0)} | ${median(pairs).toFixed(0)} (${Math.min(...pairs).toFixed(0)} to ${Math.max(...pairs).toFixed(0)}) |`);
  }
  return lines.join("\n");
}

export function main(root) {
  const runs = readdirSync(root).filter((n) => existsSync(join(root, n, "result.json"))).map((n) => ({ dir: join(root, n), ...JSON.parse(readFileSync(join(root, n, "result.json"), "utf8")) }));
  const good = runs.filter((r) => !r.problem);
  const say = [`runs ${runs.length}, failed ${runs.length - good.length}`];
  for (const r of runs.filter((r) => r.problem)) say.push(`failed: ${r.kind} ${r.side} ${r.round}: ${r.problem.split("\n")[0]}`);
  const traced = good.filter((r) => ["switch", "sidebar"].includes(r.kind)).map((r) => ({ ...r, ...traceRows(r, JSON.parse(readFileSync(join(r.dir, "trace.json"), "utf8"))) }));
  for (const r of good) for (const row of (r.rows ?? []).filter((x) => x.landed === false)) say.push(`left out: ${r.kind} ${r.side} ${r.round}: ${row.way} from ${row.from} did not land on ${row.to}`);
  for (const r of traced) if (r.clock.hits < r.clock.of * 0.6) say.push(`clock: ${r.kind} ${r.side} ${r.round} matched only ${r.clock.hits} of ${r.clock.of}`);
  const summary = {};
  if (traced.length) {
    const c = compare(traced, [["rate", "draws per second while it moves", 1, "high"], ["longest", "longest gap between draws, ms", 1, "low"], ["late", "gaps over 25 ms", 1, "low"], ["wait", "input to first draw, ms", 1, "low"], ["work", "main thread per draw, ms", 2, "low"], ["workMax", "slowest draw, ms", 1, "low"], ["page", "input to page visible, ms", 0, "low"]]);
    say.push("", "## Draws the app handed over (no recording running)", "", c.table, "", leaning(c.data));
    summary.trace = c.data;
  }
  const filmed = [];
  for (const r of good.filter((r) => r.kind.startsWith("film"))) {
    try {
      const film = new Film(r.dir);
      filmed.push({ ...r, rows: filmRows(r, film), scale: film.scale, lost: film.lost });
    } catch (e) {
      say.push(`film: ${r.kind} ${r.side} ${r.round}: ${e.message}`);
    }
  }
  if (filmed.length) {
    const c = compare(filmed, [["wait", "input to first visible movement, ms", 1, "low"], ["rate", "new pictures per second while it moves", 1, "high"], ["longest", "longest time without a new picture, ms", 1, "low"], ["late", "gaps over 25 ms", 1, "low"], ["span", "length of the movement, ms", 0, "none"]]);
    say.push("", "## Pictures in the screen recording", "", c.table, "", leaning(c.data));
    for (const r of filmed) for (const row of r.rows.filter((x) => x.problem)) say.push(`${r.kind} ${r.side} ${r.round}: ${row.way} ${row.problem}`);
    summary.film = c.data;
    writeFileSync(join(root, "film-rows.json"), JSON.stringify(filmed.map(({ side, round, kind, appearance, rows }) => ({ side, round, kind, appearance, rows }))));
  }
  const cpu = good.filter((r) => r.kind === "cpu");
  if (cpu.length) {
    say.push("", "## CPU time", "", cpuTable(cpu), "", "## Memory of the main process, MB");
    for (const r of cpu) say.push(`${r.side} ${r.round}: rest ${r.memory[0].footprintMB.map((p) => `${p.kind} ${p.footprintMB.toFixed(0)}`).join(", ")}; while sliding most ${Math.max(...r.slideMB).toFixed(0)}, median ${median(r.slideMB).toFixed(0)}; after ${r.memory.at(-1).footprintMB.map((p) => `${p.kind} ${p.footprintMB.toFixed(0)}`).join(", ")}`, ...r.memory.flatMap((m) => m.lines.map((l) => `    ${m.what}: ${l.trim()}`)));
  }
  const glass = readdirSync(root).filter((n) => /^glass-.*\.log$/.test(n)).sort();
  if (glass.length) say.push("", "## Glass view", ...glass.flatMap((n) => readFileSync(join(root, n), "utf8").trim().split("\n").map((l) => `${n.slice(6, -4)}: ${l}`)));
  writeFileSync(join(root, "summary.md"), `${say.join("\n")}\n`);
  writeFileSync(join(root, "summary.json"), JSON.stringify(summary));
  return say.join("\n");
}

if (process.argv[1]?.endsWith("analyse.mjs")) console.log(main(process.argv[2]));
