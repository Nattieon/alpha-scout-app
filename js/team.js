// Team analyzer for a Lock-In league. A 9-cat analyzer asks which stats you win; in Lock-In the questions are
// how much each lineup slot can lock in a week, how often a slot pops (60+) or goes dead (under 35), and how
// much the Lock-In format itself helps your roster compared with plain averages.
//
// Values come from the rankings (js/rankings.js): FP/G and Lock-In value (FP/G x spike factor), this season.
import { seasonPlayers, rankPlayers } from "./rankings.js?v=__V__";

export const CEILING = 60, DEAD = 35, WEEK_GAMES = 3;
const OUT = new Set(["Out", "IR", "Suspension", "Suspended"]);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const f1 = (x) => (x === null || x === undefined || Number.isNaN(x) ? "–" : (Math.round(x * 10) / 10).toFixed(1));
const pct = (x) => `${Math.round(x * 100)}%`;
const sgn = (x) => `${x >= 0 ? "+" : "−"}${f1(Math.abs(x))}`;

/** Can a player with these positions fill this lineup slot? */
export function fits(pos, slot) {
  if (slot === "UTIL") return true;
  if (pos.includes(slot)) return true;
  if (slot === "G") return pos.includes("PG") || pos.includes("SG");
  if (slot === "F") return pos.includes("SF") || pos.includes("PF");
  return false;
}

/**
 * Best lineup: the players filling `slots` that maximise the sum of `key`. Exact (bitmask search over the
 * top 12 candidates, plenty for a 10-slot lineup). Returns [{slot, p}] in slot order (p null = empty).
 */
export function bestLineup(rows, slots, key = "lock") {
  const ps = [...rows].sort((a, b) => b[key] - a[key]).slice(0, 12);
  const memo = new Map();
  const go = (i, mask) => {
    if (i === slots.length) return { v: 0, pick: [] };
    const k = i * 4096 + mask;
    if (memo.has(k)) return memo.get(k);
    const skip = go(i + 1, mask);
    let best = { v: skip.v, pick: [null, ...skip.pick] };
    for (let j = 0; j < ps.length; j++) {
      if (mask & (1 << j) || !fits(ps[j].pos, slots[i])) continue;
      const r = go(i + 1, mask | (1 << j));
      if (r.v + ps[j][key] > best.v) best = { v: r.v + ps[j][key], pick: [ps[j], ...r.pick] };
    }
    memo.set(k, best);
    return best;
  };
  const chosen = go(0, 0).pick.filter(Boolean);
  return canonical(chosen, slots, key);
}

/**
 * Arrange a chosen set of starters so the same slot means the same thing on every team: specific positions
 * first (PG, SG, SF, PF, C), then G and F, then UTIL; each slot gets the best starter who fits while the rest
 * can still be placed. So "PG" is your best point guard, and slots can be compared across the league.
 */
function canonical(starters, slots, key) {
  const rankOf = (s) => (["PG", "SG", "SF", "PF", "C"].includes(s) ? 0 : s === "G" || s === "F" ? 1 : 2);
  const order = slots.map((s, i) => i).sort((a, b) => rankOf(slots[a]) - rankOf(slots[b]) || a - b);
  const pool = [...starters].sort((a, b) => b[key] - a[key]);
  const out = new Array(slots.length).fill(null);
  // can every starter still left be placed in the slots from k on? (a slot may stay empty)
  const feasible = (k, left) => {
    if (!left.length) return true;
    if (k === order.length) return false;
    const s = slots[order[k]];
    return left.some((p) => fits(p.pos, s) && feasible(k + 1, left.filter((q) => q !== p))) || feasible(k + 1, left);
  };
  let left = pool;
  for (let k = 0; k < order.length; k++) {
    const s = slots[order[k]];
    const pick = left.find((p) => fits(p.pos, s) && feasible(k + 1, left.filter((q) => q !== p)));
    if (pick) { out[order[k]] = pick; left = left.filter((q) => q !== pick); }
  }
  return out.map((p, i) => ({ slot: slots[i], p }));
}

/** Share of a player's games at or above the ceiling, and below the dead line. */
function shape(row) {
  const fps = (row.games || []).map((g) => g[1]);
  const n = fps.length;
  const hi = n ? fps.filter((x) => x >= CEILING).length / n : 0;
  const lo = n ? fps.filter((x) => x < DEAD).length / n : 1;
  return {
    hi, lo, n,
    // over a typical week of games: at least one 60+ to lock, and every game under 35 (a dead slot)
    popWeek: 1 - (1 - hi) ** WEEK_GAMES,
    deadWeek: lo ** WEEK_GAMES,
  };
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0; };

/**
 * Analyse every team in the league.
 * players: rankPlayers(..., {by: "lock"}).list rows ({pid, name, team, pos, pg, lock, spike, gp, games}).
 * rosters: Sleeper rosters. slots: lineup slots (no BN/IR). status: {pid: injury status}.
 * Healthy = not Out / IR / suspended and not on the IR list.
 */
export function analyzeLeague({ players, rosters, slots, status = {} }) {
  const byPid = new Map(players.map((r) => [r.pid, r]));
  const teams = rosters.map((r) => {
    const reserve = new Set(r.reserve || []);
    const all = [...new Set([...(r.players || []), ...reserve])];
    const out = all.filter((p) => reserve.has(p) || OUT.has(status[p]));
    const rows = all.filter((p) => !out.includes(p)).map((p) => byPid.get(p)).filter(Boolean);
    const lineup = bestLineup(rows, slots, "lock");
    const lockSum = lineup.reduce((s, x) => s + (x.p?.lock || 0), 0);
    const avgSum = bestLineup(rows, slots, "pg").reduce((s, x) => s + (x.p?.pg || 0), 0);
    const starters = lineup.map((x) => ({ ...x, shape: x.p ? shape(x.p) : null }));
    const pops = starters.reduce((s, x) => s + (x.shape?.popWeek || 0), 0);
    const deads = starters.reduce((s, x) => s + (x.p ? x.shape.deadWeek : 1), 0);
    return {
      rosterId: r.roster_id, lineup: starters, lockSum, avgSum, boost: avgSum ? lockSum / avgSum - 1 : 0, pops, deads,
      out: out.map((p) => ({ pid: p, name: byPid.get(p)?.name || null, lock: byPid.get(p)?.lock || 0, status: reserve.has(p) ? "IR" : status[p] })),
    };
  });
  // league medians per lineup slot (slot i of each team's best lineup)
  const slotMedian = slots.map((_, i) => median(teams.map((t) => t.lineup[i].p?.lock || 0)));
  const rank = (k, hiGood = true) => {
    const s = [...teams].sort((a, b) => (hiGood ? b[k] - a[k] : a[k] - b[k]));
    for (const t of teams) t[`${k}Rank`] = s.indexOf(t) + 1;
  };
  for (const k of ["lockSum", "avgSum", "boost", "pops"]) rank(k);
  rank("deads", false);
  const avg = (k) => teams.reduce((s, t) => s + t[k], 0) / (teams.length || 1);
  return { teams, slotMedian, league: { lockSum: avg("lockSum"), avgSum: avg("avgSum"), boost: avg("boost"), pops: avg("pops"), deads: avg("deads") } };
}

// ------------------------------------------------------------------ the view
let V = null;   // {el, raw, teamName, rosterId, onClose, data}

/** Injury status by player id, from the stats/projection rows the app already has. */
function statusMap(raw) {
  const st = {};
  for (const r of [...(raw.stats || []), ...(raw.projections || [])]) {
    const s = r.player?.injury_status;
    if (r.player_id && s !== undefined) st[r.player_id] = s;
  }
  if (raw.players) for (const r of raw.rosters) for (const p of [...(r.players || []), ...(r.reserve || [])]) {
    if (!(p in st) && raw.players[p]) st[p] = raw.players[p].injury_status || null;
  }
  return st;
}

export async function openTeam(el, { raw, teamName, rosterId, onClose }) {
  V = { el, raw, teamName, rosterId, onClose };
  el.innerHTML = `<div class="h-head"><h2>Team analyzer</h2><button class="chip" id="ta-close">Back</button></div><div class="skeleton"></div>`;
  el.querySelector("#ta-close").onclick = closeTeam;
  try {
    const data = await seasonPlayers(raw.league.scoring_settings);
    const { list } = rankPlayers(data.players, { by: "lock", minGames: 1 });
    const slots = (raw.league.roster_positions || []).filter((s) => s !== "BN" && s !== "IR");
    V.a = analyzeLeague({ players: list, rosters: raw.rosters, slots, status: statusMap(raw) });
    V.at = data.at;
  } catch (e) {
    el.innerHTML = `<div class="h-head"><h2>Team analyzer</h2><button class="chip" id="ta-close">Back</button></div><p class="err">${esc(e.message)}</p>`;
    el.querySelector("#ta-close").onclick = closeTeam;
    return;
  }
  draw();
  window.scrollTo(0, 0);
}
export function closeTeam() { V?.onClose?.(); }

function draw() {
  const { el, a, raw } = V;
  const t = a.teams.find((x) => x.rosterId === V.rosterId) || a.teams[0];
  const n = a.teams.length;
  const opts = [...a.teams].sort((x, y) => V.teamName(raw, x.rosterId).localeCompare(V.teamName(raw, y.rosterId)))
    .map((x) => `<option value="${x.rosterId}"${x.rosterId === t.rosterId ? " selected" : ""}>${esc(V.teamName(raw, x.rosterId))}</option>`).join("");

  // 1. slot strength
  const diffs = t.lineup.map((x, i) => (x.p?.lock || 0) - a.slotMedian[i]);
  const maxAbs = Math.max(8, ...diffs.map(Math.abs));
  const weakest = diffs.indexOf(Math.min(...diffs));
  const slotRows = t.lineup.map((x, i) => {
    const d = diffs[i], w = Math.min(50, (Math.abs(d) / maxAbs) * 50);
    return `<tr class="${i === weakest ? "weak" : ""}">
      <td class="slot">${esc(x.slot)}</td>
      <td>${x.p ? `<b>${esc(x.p.name)}</b><div class="pmeta">${esc(x.p.team)} · ${esc(x.p.pos.join("/"))}</div>` : '<span class="muted">Empty</span>'}</td>
      <td class="num"><b>${f1(x.p?.lock || 0)}</b></td>
      <td class="num muted hide-s">${f1(a.slotMedian[i])}</td>
      <td class="vsl"><div class="vs"><div class="track"><div class="mid"></div><div class="fill ${d >= 0 ? "pos" : "neg"}" style="${d >= 0 ? "left:50%" : `right:50%`};width:${w}%"></div></div><span class="${d >= 0 ? "up" : "down"}">${sgn(d)}</span></div></td></tr>`;
  }).join("");

  // 2. ceiling & floor
  const cfRows = t.lineup.filter((x) => x.p).sort((x, y) => y.shape.hi - x.shape.hi).map((x) => `<tr>
      <td><b>${esc(x.p.name)}</b><div class="pmeta">${x.shape.n} games</div></td>
      <td class="num">${pct(x.shape.hi)}</td><td class="num"><b>${pct(x.shape.popWeek)}</b></td>
      <td class="num">${pct(x.shape.lo)}</td><td class="num hide-s">${pct(x.shape.deadWeek)}</td></tr>`).join("");

  // 3. built for Lock-In?
  const boostWord = t.boost > a.league.boost + 0.01 ? "more than" : t.boost < a.league.boost - 0.01 ? "less than" : "about the same as";
  const spiky = t.lineup.filter((x) => x.p).sort((x, y) => y.p.spike - x.p.spike);
  const ord = (k) => `${k}${["th", "st", "nd", "rd"][(k % 100 > 10 && k % 100 < 14) ? 0 : Math.min(k % 10, 4) % 4] || "th"}`;

  el.innerHTML = `
    <div class="h-head"><h2>Team analyzer</h2><button class="chip" id="ta-close">Back</button></div>
    <div class="rk-controls"><label class="f">Team <select id="ta-team">${opts}</select></label></div>
    <p class="muted rk-sub">Best healthy lineup by Lock-In value (the score you'd expect to keep in a 3–4 game week), this season's games, your league's scoring.
      ${t.out.length ? `Left out as injured: ${t.out.map((o) => `${esc(o.name || "player")} (${esc(o.status || "Out")})`).join(", ")}.` : ""}</p>

    <div class="ta-kpis">
      <div class="kpi"><span>Lineup Lock-In value</span><b>${f1(t.lockSum)}</b><small>${ord(t.lockSumRank)} of ${n} · league avg ${f1(a.league.lockSum)}</small></div>
      <div class="kpi"><span>60+ slots a week</span><b>${f1(t.pops)}</b><small>${ord(t.popsRank)} of ${n} · league avg ${f1(a.league.pops)}</small></div>
      <div class="kpi"><span>Dead slots a week</span><b>${f1(t.deads)}</b><small>${ord(t.deadsRank)} fewest of ${n} · league avg ${f1(a.league.deads)}</small></div>
      <div class="kpi"><span>Lock-In boost</span><b>${sgn(t.boost * 100).replace(/\.\d$/, "")}%</b><small>${ord(t.boostRank)} of ${n} · league avg ${Math.round(a.league.boost * 100)}%</small></div>
    </div>

    <section class="ta-card">
      <h3>Slot strength</h3>
      <p class="muted rk-sub">Your starter in each slot vs the league's median starter in that slot. Weakest slot highlighted: that's where an upgrade helps most.</p>
      <div class="rk-wrap"><table class="rk-table ta-slots">
        <thead><tr><th>Slot</th><th>Player</th><th class="num">Lock-In</th><th class="num hide-s">League</th><th>vs league</th></tr></thead>
        <tbody>${slotRows}</tbody></table></div>
    </section>

    <section class="ta-card">
      <h3>Ceiling &amp; floor</h3>
      <p class="muted rk-sub">How often each starter pops (${CEILING}+) or flops (under ${DEAD}). "A week" assumes ${WEEK_GAMES} games: at least one ${CEILING}+ to lock, or all ${WEEK_GAMES} under ${DEAD} (a dead slot).</p>
      <div class="rk-wrap"><table class="rk-table">
        <thead><tr><th>Starter</th><th class="num">${CEILING}+ games</th><th class="num">${CEILING}+ week</th><th class="num">Under ${DEAD}</th><th class="num hide-s">Dead week</th></tr></thead>
        <tbody>${cfRows}</tbody></table></div>
    </section>

    <section class="ta-card">
      <h3>Built for Lock-In?</h3>
      <p>Your lineup is worth <b>${f1(t.avgSum)}</b> on plain averages and <b>${f1(t.lockSum)}</b> in Lock-In, a <b>${sgn(t.boost * 100).replace(/\.\d$/, "")}%</b> boost, ${boostWord} the league's typical ${Math.round(a.league.boost * 100)}%.
        ${t.boost > a.league.boost + 0.01 ? "Your spiky players get more from being able to lock their best game." : t.boost < a.league.boost - 0.01 ? "Your lineup is steady: high floors, but Lock-In's ability to keep a big game helps you less than most." : ""}</p>
      <p class="muted rk-sub">Spikiest: ${spiky.slice(0, 3).map((x) => `${esc(x.p.name)} ×${x.p.spike.toFixed(2)}`).join(", ")} · Steadiest: ${spiky.slice(-3).reverse().map((x) => `${esc(x.p.name)} ×${x.p.spike.toFixed(2)}`).join(", ")}</p>
    </section>`;
  el.querySelector("#ta-close").onclick = closeTeam;
  el.querySelector("#ta-team").onchange = (e) => { V.rosterId = Number(e.target.value); draw(); };
}
