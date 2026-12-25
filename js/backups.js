// Backup watchlist: when a key player sits, who takes his role?
// For every key player (a real starter: 8+ games, FP/G and minutes above the bars below) it looks at the
// games his team has already played WITHOUT him this season and compares each teammate's minutes and
// fantasy points in those games with the games he played. The teammate who gains most is his backup.
// "Takes the role" = one teammate absorbs a big share of his minutes; "shared" = the minutes are split
// (a committee, like a backup center), which is the case where a waiver claim usually disappoints.
// Data: the same season summaries as Rankings (each game: date, points in this league's scoring, minutes,
// the team he played for that week) and the season schedule. Display only: nothing here changes a call.
import * as S from "./sleeper.js?v=__V__";
import { seasonPlayers } from "./rankings.js?v=__V__";

export const KEY_GAMES = 8;     // a key player has played at least this many games
export const KEY_FPG = 38;      // ... averages at least this many fantasy points
export const KEY_MIN = 26;      // ... and this many minutes
export const MIN_SAMPLE = 3;    // games without (and with) him before a split counts
export const CLEAR_SHARE = 0.4; // the top teammate takes at least this share of his minutes ...
export const CLEAR_GAIN = 8;    // ... and gains at least this many minutes ...
export const CLEAR_GAP = 0.6;   // ... and the next teammate gains at most this share of the top one's gain

const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const split = (games) => ({ n: games.length, fp: avg(games.map((g) => g[1])), min: avg(games.map((g) => g[2])) });

/** Completed game dates per team: {team: [date, ...]} (sorted). */
export function teamDatesOf(schedule) {
  const t = {};
  for (const g of schedule || []) if (g.status === "complete") for (const k of [g.home?.team, g.away?.team]) if (k) (t[k] ||= []).push(g.date);
  for (const k of Object.keys(t)) t[k] = [...new Set(t[k])].sort();
  return t;
}

/**
 * players: [{pid, name, team, pos, games: [[date, fp, min, team], ...]}] (this season, completed games only).
 * teamDates: {team: [date, ...]}. Returns one row per key player who has missed games:
 * {x: {pid, name, team, fpg, mpg, gp, missed, missedDates}, mates: [{pid, name, wo, with, gainMin, gainFp}], tag, share}
 * tag: "clear" | "shared" | "few" (fewer than MIN_SAMPLE games without him).
 */
export function backupSplits(players, teamDates) {
  const byTeam = {};
  for (const p of players) for (const g of p.games) if (g[3]) ((byTeam[g[3]] ||= new Map()).set(p.pid, p));
  const rows = [];
  for (const x of players) {
    if (x.games.length < KEY_GAMES) continue;
    const fpg = avg(x.games.map((g) => g[1])), mpg = avg(x.games.map((g) => g[2]));
    if (fpg < KEY_FPG || mpg < KEY_MIN) continue;
    const last = x.games[x.games.length - 1], T = last[3];
    if (!T || !teamDates[T]) continue;
    const mine = x.games.filter((g) => g[3] === T);
    const other = x.games.some((g) => g[3] && g[3] !== T);
    // his time on this team: from opening night if he played for no one else, else from his first game here
    const from = other ? mine[0][0] : "";
    const played = new Set(mine.map((g) => g[0]));
    const missed = teamDates[T].filter((d) => d >= from && !played.has(d));
    if (!missed.length) continue;
    const off = new Set(missed);
    const mates = [];
    for (const y of byTeam[T]?.values() || []) {
      if (y.pid === x.pid) continue;
      const ys = y.games.filter((g) => g[3] === T);
      const wo = ys.filter((g) => off.has(g[0])), wi = ys.filter((g) => played.has(g[0]));
      if (!wo.length) continue;
      const a = split(wo), b = split(wi);
      const ok = b.n >= MIN_SAMPLE;
      mates.push({ pid: y.pid, name: y.name, pos: y.pos, wo: a, with: b,
        gainMin: ok ? a.min - b.min : null, gainFp: ok ? a.fp - b.fp : null });
    }
    // order: biggest fantasy gain (a big enough sample on both sides) first, then points without him
    mates.sort((p, q) => ((q.wo.n >= MIN_SAMPLE ? 1 : 0) - (p.wo.n >= MIN_SAMPLE ? 1 : 0))
      || ((q.gainFp ?? -1e9) - (p.gainFp ?? -1e9)) || (q.wo.fp - p.wo.fp));
    const top = mates[0];
    let tag = "few", share = null;
    const gains = mates.filter((m) => m.wo.n >= MIN_SAMPLE && m.gainMin !== null).map((m) => m.gainMin).sort((p, q) => q - p);
    if (top && top.wo.n >= MIN_SAMPLE && gains.length) {
      const [g1, g2] = gains;
      share = g1 / mpg;
      tag = g1 >= CLEAR_GAIN && share >= CLEAR_SHARE && !(g2 > g1 * CLEAR_GAP) ? "clear" : "shared";
    }
    rows.push({ x: { pid: x.pid, name: x.name, team: T, pos: x.pos, fpg, mpg, gp: x.games.length, missed: missed.length, missedDates: missed },
      mates: mates.slice(0, 3), tag, share });
  }
  return rows.sort((p, q) => q.x.missed - p.x.missed || q.x.fpg - p.x.fpg);
}

// ------------------------------------------------------------------ view
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const f1 = (x) => (x === null || x === undefined || Number.isNaN(x) ? "–" : (Math.round(x * 10) / 10).toFixed(1));
const sgn = (x) => (x === null || x === undefined ? "–" : `${x >= 0 ? "+" : ""}${f1(x)}`);
const OUT = new Set(["Out", "IR", "Suspended", "Doubtful"]);

const V = { faOnly: true };

/** opts: {raw, teamName(raw, rosterId), rosterId, onClose} */
export async function openBackups(el, opts) {
  Object.assign(V, opts, { el });
  el.innerHTML = `<div class="h-head"><h2>Backup watchlist</h2><button class="chip" id="bk-close">Back</button></div><div class="skeleton"></div>`;
  el.querySelector("#bk-close").onclick = () => V.onClose?.();
  try {
    const st = await S.state();
    const [season, dump] = await Promise.all([seasonPlayers(opts.raw.league.scoring_settings), S.allPlayers().catch(() => ({}))]);
    const schedule = await S.schedule(st.league_season);
    V.rows = backupSplits(season.players, teamDatesOf(schedule));
    V.dump = dump || {};
    V.owners = {};
    for (const r of opts.raw.rosters) for (const pid of [...(r.players || []), ...(r.reserve || [])]) V.owners[pid] = r.roster_id;
    // the claim bar: your 10th best player by points per game (a pickup below that wouldn't start for you)
    const pg = new Map(season.players.map((p) => [p.pid, avg(p.games.map((g) => g[1]))]));
    const me = opts.raw.rosters.find((r) => r.roster_id === opts.rosterId);
    const mineFpg = (me?.players || []).filter((p) => !(me.reserve || []).includes(p)).map((p) => pg.get(p) || 0).sort((a, b) => b - a);
    V.bar = mineFpg[9] ?? mineFpg[mineFpg.length - 1] ?? 30;
    draw();
  } catch (e) {
    el.innerHTML = `<div class="h-head"><h2>Backup watchlist</h2><button class="chip" id="bk-close">Back</button></div><p class="muted">Couldn't load: ${esc(e.message)}</p>`;
    el.querySelector("#bk-close").onclick = () => V.onClose?.();
  }
}

function ownerOf(pid) {
  const rid = V.owners[pid];
  if (rid === undefined) return { fa: true, label: "Free agent" };
  return { fa: false, mine: rid === V.rosterId, label: rid === V.rosterId ? "You" : V.teamName(V.raw, rid) };
}

function rowHtml(r) {
  const x = r.x, st = V.dump[x.pid]?.injury_status || "";
  const m = r.mates[0];
  const tagTxt = { clear: "Takes the role", shared: "Shared role", few: "Too few games" }[r.tag];
  const mateHtml = (y, main) => {
    const o = ownerOf(y.pid);
    const worth = main && r.tag === "clear" && o.fa && y.wo.fp >= V.bar;
    return `<div class="bk-mate${main ? "" : " minor"}">
      <div><b>${esc(y.name)}</b> <span class="bk-own${o.fa ? " fa" : o.mine ? " mine" : ""}">${esc(o.label)}</span>${worth ? ' <span class="bk-worth">Worth a claim</span>' : ""}</div>
      <div class="pmeta">Without him: <b>${f1(y.wo.fp)}</b> FP/G, ${f1(y.wo.min)} min (${y.wo.n} g) · with him: ${f1(y.with.fp)}, ${f1(y.with.min)} min (${y.with.n} g)${y.gainFp !== null ? ` · <b class="${y.gainFp >= 0 ? "up" : "down"}">${sgn(y.gainFp)}</b> FP/G` : ""}</div></div>`;
  };
  return `<div class="bk-row">
    <div class="bk-x"><b>${esc(x.name)}</b>${st ? ` <span class="bk-st${OUT.has(st) ? " out" : ""}">${esc(st)}</span>` : ""}
      <div class="pmeta">${esc(x.team)} · ${f1(x.fpg)} FP/G · ${f1(x.mpg)} min · missed ${x.missed} of ${x.missed + x.gp} games</div></div>
    <div class="bk-who"><span class="bk-tag ${r.tag}">${tagTxt}</span>${m ? mateHtml(m, true) : '<span class="muted">No teammate data</span>'}
      ${r.mates.slice(1, 3).map((y) => mateHtml(y, false)).join("")}</div></div>`;
}

function draw() {
  const { el } = V;
  const keep = (r) => !V.faOnly || r.mates.some((y) => ownerOf(y.pid).fa);
  const isOut = (r) => OUT.has(V.dump[r.x.pid]?.injury_status || "");
  const isQ = (r) => (V.dump[r.x.pid]?.injury_status || "") === "Questionable";
  const now = V.rows.filter((r) => (isOut(r) || isQ(r)) && keep(r)).sort((p, q) => (isOut(q) - isOut(p)) || q.x.fpg - p.x.fpg);
  const watch = V.rows.filter((r) => !isOut(r) && !isQ(r) && keep(r));
  el.innerHTML = `
    <div class="h-head"><h2>Backup watchlist</h2><button class="chip" id="bk-close">Back</button></div>
    <p class="muted rk-sub">When a key player sits, who takes his role? Built from the games his team has already played <b>without</b> him this season:
      each teammate's points and minutes in those games vs the games he played. <b>Takes the role</b> = one teammate soaks up a big share of his minutes;
      <b>Shared role</b> = the minutes get split (the Jaxson Hayes case: a claim that disappoints). <b>Worth a claim</b> = takes the role, is a free agent,
      and scored at least ${f1(V.bar)} FP/G without him (your 10th best player now).</p>
    <div class="rk-controls"><label class="f"><input type="checkbox" id="bk-fa"${V.faOnly ? " checked" : ""}> Only show backups who are free agents</label></div>
    <section class="ta-card"><h3>Out or questionable now</h3>
      ${now.length ? now.map(rowHtml).join("") : '<p class="muted">No key player is listed out or questionable right now.</p>'}</section>
    <section class="ta-card"><h3>Watchlist: key players who've missed games</h3>
      <p class="muted rk-sub">Most games missed first: the injury-prone ones. Decide now which backups are worth your #1, so you can act the minute news drops.</p>
      ${watch.map(rowHtml).join("") || '<p class="muted">Nothing to show.</p>'}</section>
    <p class="muted rk-sub">Small samples swing: 3–4 games without him is a hint, not proof. A trade or a coach's change can make old games out of date.</p>`;
  el.querySelector("#bk-close").onclick = () => V.onClose?.();
  el.querySelector("#bk-fa").onchange = (e) => { V.faOnly = e.target.checked; draw(); };
}
