import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = process.argv[2];
const films = join(root, "films");
mkdirSync(films, { recursive: true });
const load = (n) => ({ dir: join(root, n), ...JSON.parse(readFileSync(join(root, n, "result.json"), "utf8")), meta: JSON.parse(readFileSync(join(root, n, "frames.json"), "utf8")) });
const names = readdirSync(root).filter((n) => n.startsWith("film") && existsSync(join(root, n, "window.mov")) && existsSync(join(root, n, "frames.json")));
const run = (args) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args], { stdio: "inherit" });
const inMovie = (film, t) => {
  const near = film.meta.frames.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  return (near.host + t - near.t - film.meta.frames[0].host) / 1000;
};
const cut = (film, row, lead, length) => ["-ss", String(Math.max(0, inMovie(film, row.t) - lead)), "-t", String(length), "-i", join(film.dir, "window.mov")];

for (const name of names.filter((n) => n.includes("-before-"))) {
  const other = name.replace("-before-", "-after-");
  if (!names.includes(other)) continue;
  const b = load(name), a = load(other);
  if (b.problem || a.problem) continue;
  const w = Math.min(960, b.meta.width);
  const title = `${b.kind.slice(4)}-${b.appearance}-${b.round}`;
  const seen = new Set();
  const parts = [];
  b.rows.forEach((row, i) => {
    const what = row.to !== undefined ? `${row.way} ${row.first ? "first switch" : "repeated"}` : `${row.way} ${row.show ? "shows" : "hides"}${row.first ? " first" : ""}`;
    if (seen.has(what) || !a.rows[i]) return;
    seen.add(what);
    const label = join(films, "label.png"), file = join(films, `${title}-${i}.mp4`);
    execFileSync(join(homedir(), "w2/label"), [label, String(w * 2 + 4), what]);
    const side = `fps=60,scale=${w}:-2,setsar=1`;
    run([...cut(b, row, 0.3, 1.6), ...cut(a, a.rows[i], 0.3, 1.6), "-i", label, "-filter_complex", `[0:v]${side},pad=iw+4:ih:0:0:color=0x2a2a2e[l];[1:v]${side}[r];[l][r]hstack=shortest=1[v];[2:v]format=yuv420p[t];[t][v]vstack,format=yuv420p[o]`, "-map", "[o]", "-r", "60", "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", file]);
    parts.push(file);
    if (row.way !== "click" && row.to !== undefined) return;
    const s = b.meta.scale, crop = `setpts=8*PTS,fps=60,crop=${260 * s}:${48 * s}:0:0,scale=1040:192:flags=neighbor,setsar=1`;
    execFileSync(join(homedir(), "w2/label"), [label, "2084", `${what}, 8x slower`]);
    run([...cut(b, row, 0.05, 0.7), ...cut(a, a.rows[i], 0.05, 0.7), "-i", label, "-filter_complex", `[0:v]${crop},pad=iw+4:ih:0:0:color=0x2a2a2e[l];[1:v]${crop}[r];[l][r]hstack=shortest=1[v];[2:v]format=yuv420p[t];[t][v]vstack,format=yuv420p[o]`, "-map", "[o]", "-r", "60", "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", join(films, `buttons-${title}-${i}-${what.replaceAll(" ", "-")}.mp4`)]);
  });
  console.log("film", title, parts.length, "parts");
}
