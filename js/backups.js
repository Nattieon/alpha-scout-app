// Backup watchlist: when a key player sits, who takes his role?
// For every key player (a real starter: 8+ games, FP/G and minutes above the bars below) it looks at the
// games his team has already played WITHOUT him this season and compares each teammate's minutes and
// fantasy points in those games with the games he played. The teammate who gains most is his backup.
// "Takes the role" = one fantasy-relevant teammate gains clearly more than anyone else; "shared" = the gains are
// split (a committee, like a backup center), which is the case where a waiver claim usually disappoints.
// Deep-bench players who go from 3 to 12 minutes are left out of that test (under REL_FPG without him).
// Data: the same season summaries as Rankings (each game: date, points in this league's scoring, minutes,
// the team he played for that week) and the season schedule. Display only: nothing here changes a call.
import * as S from "./sleeper.js?v=__V__";
import { seasonPlayers } from "./rankings.js?v=__V__";

export const KEY_GAMES = 8;     // a key player has played at least this many games
export const KEY_FPG = 38;      // ... averages at least this many fantasy points
export const KEY_MIN = 26;      // ... and this many minutes
export const MIN_SAMPLE = 3;    // games without (and with) him before a split counts
export const REL_FPG = 20;      // a candidate counts as fantasy-relevant from this many FP/G without him
export const CLEAR_GAIN = 8;    // "takes the role": the top relevant teammate gains at least this many FP/G ...
export const CLEAR_TOP = 25;    // ... scores at least this many FP/G without him ...
export const CLEAR_GAP = 0.65;  // ... and the next relevant teammate gains at most this share of his gain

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
 * tag: "clear" | "shared" | "few" (fewer than MIN_SAMPLE games without him) | "none" (hasn't missed a game).
 * mates: every teammate on his team now; a split with n = 0 (fp/min null) means no data yet.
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
    const off = new Set(missed);
    const mates = [];
    for (const y of byTeam[T]?.values() || []) {
      if (y.pid === x.pid) continue;
      const ys = y.games.filter((g) => g[3] === T);
      if (!ys.length || y.team !== T) continue;          // only players on this team now
      const wo = ys.filter((g) => off.has(g[0])), wi = ys.filter((g) => played.has(g[0]));
      const a = split(wo), b = split(wi);                // n = 0: no data yet (shown blank)
      const ok = a.n > 0 && b.n >= MIN_SAMPLE;
      const same = (y.pos || []).some((q) => (x.pos || []).includes(q));
      mates.push({ pid: y.pid, name: y.name, pos: y.pos, same, wo: a, with: b,
        gainMin: ok ? a.min - b.min : null, gainFp: ok ? a.fp - b.fp : null });
    }
    // order: biggest fantasy gain (enough games on both sides) first; then any games without him; then the rest
    // (no data yet) by same position first, then minutes
    const rank = (m) => (m.wo.n >= MIN_SAMPLE && m.gainFp !== null ? (m.wo.fp >= REL_FPG ? 3 : 2) : m.wo.n > 0 ? 1 : 0);
    mates.sort((p, q) => (rank(q) - rank(p)) || ((q.gainFp ?? -1e9) - (p.gainFp ?? -1e9))
      || ((q.wo.fp ?? -1) - (p.wo.fp ?? -1)) || ((q.same ? 1 : 0) - (p.same ? 1 : 0)) || ((q.with.min ?? 0) - (p.with.min ?? 0)));
    const top = mates[0];
    let tag = missed.length ? "few" : "none", share = null;
    const rel = mates.filter((m) => m.wo.n >= MIN_SAMPLE && m.gainFp !== null && m.wo.fp >= REL_FPG);
    if (top && top.wo.n >= MIN_SAMPLE) {
      tag = "shared";
      if (rel.length && rel[0] === top) {
        const g1 = top.gainFp, g2 = rel[1]?.gainFp ?? 0;
        share = g1 / fpg;
        if (g1 >= CLEAR_GAIN && top.wo.fp >= CLEAR_TOP && !(g2 > g1 * CLEAR_GAP)) tag = "clear";
      }
    }
    rows.push({ x: { pid: x.pid, name: x.name, team: T, pos: x.pos, fpg, mpg, gp: x.games.length, missed: missed.length, missedDates: missed },
      mates, tag, share });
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
  const tagTxt = { clear: "Takes the role", shared: "Shared role", few: "Too few games", none: "Hasn't missed a game" }[r.tag];
  const top = r.mates[0];
  const topO = top && ownerOf(top.pid);
  const worth = top && r.tag === "clear" && topO.fa && top.wo.fp >= V.bar;
  const cell = (v, d = 1) => (v === null || v === undefined ? "" : d ? f1(v) : String(v));
  const list = V.faOnly ? r.mates.filter((y) => ownerOf(y.pid).fa) : r.mates;
  const rows = list.map((y) => {
    const o = ownerOf(y.pid);
    return `<tr class="${y === top && r.tag !== "none" ? "top" : ""}">
      <td><b>${esc(y.name)}</b><div class="pmeta">${esc((y.pos || []).join("/"))}</div></td>
      <td class="bk-own${o.fa ? " fa" : o.mine ? " mine" : ""}">${esc(o.label)}</td>
      <td class="num">${cell(y.wo.n ? y.wo.fp : null)}</td><td class="num">${cell(y.wo.n ? y.wo.min : null)}</td><td class="num">${y.wo.n || ""}</td>
      <td class="num hide-s">${cell(y.with.n ? y.with.fp : null)}</td><td class="num hide-s">${cell(y.with.n ? y.with.min : null)}</td>
      <td class="num">${y.gainFp === null ? "" : `<b class="${y.gainFp >= 0 ? "up" : "down"}">${sgn(y.gainFp)}</b>`}</td></tr>`;
  }).join("");
  return `<details class="bk-row"${V.open?.has(x.pid) ? " open" : ""} data-pid="${esc(x.pid)}">
    <summary>
      <div class="bk-x"><b>${esc(x.name)}</b>${st ? ` <span class="bk-st${OUT.has(st) ? " out" : ""}">${esc(st)}</span>` : ""}
        <div class="pmeta">${esc(x.team)} · ${f1(x.fpg)} FP/G · ${f1(x.mpg)} min · missed ${x.missed} of ${x.missed + x.gp} games</div></div>
      <div class="bk-who"><span class="bk-tag ${r.tag}">${tagTxt}</span>
        ${top && r.tag !== "none" && top.wo.n ? `<div><b>${esc(top.name)}</b> <span class="bk-own${topO.fa ? " fa" : topO.mine ? " mine" : ""}">${esc(topO.label)}</span>${worth ? ' <span class="bk-worth">Worth a claim</span>' : ""}
          <div class="pmeta">Without him: <b>${f1(top.wo.fp)}</b> FP/G, ${f1(top.wo.min)} min (${top.wo.n} g)${top.gainFp !== null ? ` · <b class="${top.gainFp >= 0 ? "up" : "down"}">${sgn(top.gainFp)}</b> vs with him` : ""}</div></div>`
          : '<div class="pmeta">No games without him yet: candidates listed blank below</div>'}
        <span class="pmeta bk-more">All ${list.length} candidates ▾</span></div>
    </summary>
    <div class="rk-wrap"><table class="rk-table bk-table">
      <thead><tr><th>Candidate</th><th>Owner</th><th class="num">FP/G w/o</th><th class="num">Min w/o</th><th class="num">G w/o</th><th class="num hide-s">FP/G with</th><th class="num hide-s">Min with</th><th class="num">Gain</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="8" class="muted">No free-agent candidates on this team.</td></tr>'}</tbody></table></div>
  </details>`;
}

function draw() {
  const { el } = V;
  V.open ||= new Set();
  const isOut = (r) => OUT.has(V.dump[r.x.pid]?.injury_status || "");
  const isQ = (r) => (V.dump[r.x.pid]?.injury_status || "") === "Questionable";
  const now = V.rows.filter((r) => isOut(r) || isQ(r)).sort((p, q) => (isOut(q) - isOut(p)) || q.x.fpg - p.x.fpg);
  const watch = V.rows.filter((r) => !isOut(r) && !isQ(r));
  el.innerHTML = `
    <div class="h-head"><h2>Backup watchlist</h2><button class="chip" id="bk-close">Back</button></div>
    <p class="muted rk-sub">When a key player sits, who takes his role? Built from the games his team has already played <b>without</b> him this season:
      each teammate's points and minutes in those games vs the games he played. <b>Takes the role</b> = one teammate gains clearly more than anyone else;
      <b>Shared role</b> = the extra points get split (the Jaxson Hayes case: a claim that disappoints). <b>Worth a claim</b> = takes the role, is a free agent,
      and scored at least ${f1(V.bar)} FP/G without him (your 10th best player now). Tap a player for every candidate on his team; blank = no games without him yet.</p>
    <div class="rk-controls"><label class="f"><input type="checkbox" id="bk-fa"${V.faOnly ? " checked" : ""}> Only list candidates who are free agents</label></div>
    <section class="ta-card"><h3>Out or questionable now</h3>
      ${now.length ? now.map(rowHtml).join("") : '<p class="muted">No key player is listed out or questionable right now.</p>'}</section>
    <section class="ta-card"><h3>Watchlist: every key player</h3>
      <p class="muted rk-sub">Most games missed first: the injury-prone ones. Decide now which backups are worth your #1, so you can act the minute news drops.</p>
      ${watch.map(rowHtml).join("") || '<p class="muted">Nothing to show.</p>'}</section>
    <p class="muted rk-sub">Small samples swing: 3–4 games without him is a hint, not proof. A trade or a coach's change can make old games out of date.</p>`;
  el.querySelector("#bk-close").onclick = () => V.onClose?.();
  el.querySelector("#bk-fa").onchange = (e) => { V.faOnly = e.target.checked; draw(); };
  for (const d of el.querySelectorAll("details.bk-row")) d.ontoggle = () => { if (d.open) V.open.add(d.dataset.pid); else V.open.delete(d.dataset.pid); };
}
