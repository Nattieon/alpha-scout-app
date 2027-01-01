// Turns raw Sleeper data into slot states, per-game projections and lock calls.
import { buildShape, lockBars, lockCall, percentileOf, slotMoments, slotValue, winProbability } from "./lockmath.js?v=__V__";
import { availabilityProfile, gameSitRisks, shiftDay } from "./availability.js?v=__V__";
import { canFill, chooseLockSlot, planSlots } from "./swaps.js?v=__V__";
import { chainOf } from "./chains.js?v=__V__";

// A score in the top 20% of a player's own games is always locked (see decide).
export const BIG_GAME = 0.8;
export const DEFAULTS = { baseDnp: 0.04, pairRest: 0.19, injuryDecay: 0.7, mode: "win", cvPrior: 0.30, projBasis: "next", oppSwaps: true, cushion: 0, b2bFlags: {} };

// ------------------------------------------------------------------ per-minute ranges (lab, Dec 28)
// A game's points = points per minute x minutes, and both swing. Minutes swing most for low-projected
// players (rotation changes, injuries ahead of them): they get 8+ extra minutes in 13% of games vs 1-4%
// for better players. minRatios = game minutes / expected minutes over 2,468 games this season,
// 21 quantiles per Sleeper-projection tier (<30, 30-45, 45+). stretch widens each tier's range so the
// tails come out right when tested on games the numbers weren't fitted to (top/bottom 10% about 10% each).
// lowShift: Sleeper projections under 30 run 3-4 points low, so they are nudged up.
export const PM = {
  on: true, tiers: [30, 45], stretch: [1.2, 1.1, 1.1], lowShift: 0.08,
  minRatios: [
    [0.607, 0.737, 0.806, 0.858, 0.89, 0.919, 0.947, 0.981, 1.012, 1.046, 1.073, 1.1, 1.117, 1.145, 1.165, 1.187, 1.207, 1.246, 1.291, 1.387, 1.507],
    [0.595, 0.742, 0.806, 0.846, 0.882, 0.912, 0.94, 0.964, 0.985, 1.003, 1.02, 1.038, 1.054, 1.069, 1.085, 1.108, 1.129, 1.154, 1.176, 1.212, 1.285],
    [0.685, 0.774, 0.831, 0.877, 0.907, 0.933, 0.954, 0.974, 0.991, 1.003, 1.013, 1.028, 1.041, 1.054, 1.064, 1.08, 1.089, 1.104, 1.123, 1.151, 1.225],
  ],
};
const pmTier = (proj) => (proj < PM.tiers[0] ? 0 : proj < PM.tiers[1] ? 1 : 2);
const stretchShape = (shape, k) => {
  const s = shape.map((x) => Math.max(0, 1 + k * (x - 1)));
  const m = s.reduce((t, x) => t + x, 0) / s.length;
  return m > 0 ? s.map((x) => x / m) : shape;
};
/** 41 equally likely ratios (mean 1) of (game rate / his rate) x (game minutes / expected minutes). */
export function perMinuteShape(rateRatios, minRatios, tier) {
  const rate = buildShape(rateRatios, { cvPrior: 0.25, pseudo: 8, q: 21 });
  const mins = buildShape([...minRatios, ...PM.minRatios[tier]], { cvPrior: 0.15, pseudo: 4, q: 21 });
  const prod = [];
  for (const a of rate) for (const b of mins) prod.push(a * b);
  prod.sort((x, y) => x - y);
  const q = Array.from({ length: 41 }, (_, k) => prod[Math.floor(((k + 0.5) / 41) * prod.length)]);
  const m = q.reduce((t, x) => t + x, 0) / q.length;
  return stretchShape(q.map((x) => x / m), PM.stretch[tier]);
}
export const INJ = { on: true, games: 8, fpg: 38, min: 26, minOut: 2, boost: 0.08, up: 1.25 };
/** Widen only the upside of a range (ratios above 1), then re-centre on a mean of 1. */
export function widenUpside(shape, k) {
  const s = shape.map((x) => (x > 1 ? 1 + k * (x - 1) : x));
  const m = s.reduce((t, x) => t + x, 0) / s.length;
  return s.map((x) => x / m);
}
const cvOfShape = (shape) => Math.sqrt(shape.reduce((t, r) => t + (r - 1) ** 2, 0) / shape.length);

// ------------------------------------------------------------------ scoring
const BONUS = {
  bonus_pt_40p: (s) => (s.pts || 0) >= 40, bonus_pt_50p: (s) => (s.pts || 0) >= 50,
  bonus_reb_20p: (s) => (s.reb || 0) >= 20, bonus_ast_15p: (s) => (s.ast || 0) >= 15,
};

/** Fantasy points with the league's own Sleeper scoring_settings. null if no stat line. */
export function fantasyPoints(stats, scoring, { projected = false } = {}) {
  if (!stats || !Object.keys(stats).length) return null;
  const s = { ...stats };
  const tens = ["pts", "reb", "ast", "stl", "blk"].filter((k) => (s[k] || 0) >= 10).length;
  if (s.dd === undefined) s.dd = tens >= 2 ? 1 : 0;
  if (s.td === undefined) s.td = tens >= 3 ? 1 : 0;
  for (const k of ["fgmi", "ftmi", "tpmi"]) {
    const [m, a] = { fgmi: ["fgm", "fga"], ftmi: ["ftm", "fta"], tpmi: ["tpm", "tpa"] }[k];
    if (s[k] === undefined) s[k] = Math.max((s[a] || 0) - (s[m] || 0), 0);
  }
  let total = 0;
  for (const [k, w] of Object.entries(scoring || {})) {
    if (!w) continue;
    const v = BONUS[k] ? (projected ? 0 : BONUS[k](s) ? 1 : 0) : s[k] || 0;
    total += w * v;
  }
  return Math.round(total * 100) / 100;
}

// ------------------------------------------------------------------ dates
export function todayET(at = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(at);
}
export const dow = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
export const md = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

// ------------------------------------------------------------------ build
/**
 * raw: {league, rosters, users, matchups, schedule, stats: [...rows], projections: [...rows], week, players?,
 *       logs?: {pid: [{date, stats}]}  -- each starter's game log (last season + this season)}
 * myUserId: Sleeper user_id of the viewer (raw.viewRosterId, if set, picks the team instead).
 * marks: {pid: "YYYY-MM-DD" | "locked" | "open"} -- the viewer's lock overrides for this week (either
 *        team): the date of the locked game ("locked" = his latest game), or "open" for not locked.
 */
export function buildModel(raw, myUserId, cfg = {}, marks = {}) {
  const c = { ...DEFAULTS, ...cfg };
  const availCfg = { normalPrior: c.baseDnp, pairPrior: c.pairRest, injuryDecay: c.injuryDecay };
  marks = normalizeMarks(marks);
  const scoring = raw.league.scoring_settings || {};
  const today = raw.today || todayET();
  const week = raw.week;

  // Schedule: team -> games (whole season, for back-to-back detection) and this week's games.
  const teamGames = {};
  for (const g of raw.schedule) {
    for (const [side, other] of [["home", "away"], ["away", "home"]]) {
      const t = g[side]?.team;
      if (!t) continue;
      const tip = raw.tipoffs?.[g.date]?.[t];       // "HH:MM" Eastern, when known
      (teamGames[t] ||= []).push({ date: g.date, status: g.status, opp: g[other]?.team, home: side === "home", week: g.week, id: g.game_id, tip: tip ? `${g.date}T${tip}` : null });
    }
  }
  for (const t in teamGames) teamGames[t].sort((a, b) => a.date.localeCompare(b.date));
  const weekDates = [...new Set(raw.schedule.filter((g) => g.week === week).map((g) => g.date))].sort();

  // Per-player rows.
  const actual = {}, proj = {}, info = {};
  for (const r of raw.stats) { (actual[r.player_id] ||= {})[r.date] = r; if (r.player) info[r.player_id] ||= { ...r.player, team: r.team || r.player.team }; }
  for (const r of raw.projections) { (proj[r.player_id] ||= {})[r.date] = r; if (r.player) info[r.player_id] = { ...r.player, team: r.team || r.player.team }; }
  const dump = raw.players || {};

  // Stacked absences (lab, Jan 1): when 2+ of a team's key regulars sit, the players left beat Sleeper's
  // projection by ~4 points and hit 1.5x their projection twice as often (26% vs 12%, 47 games this
  // season). With one out, Sleeper already adjusts (+0.6), so nothing changes then.
  const todayStr = raw.today || new Date().toISOString().slice(0, 10);
  const seasonStart = `${+todayStr.slice(5, 7) >= 8 ? todayStr.slice(0, 4) : +todayStr.slice(0, 4) - 1}-08-01`;
  let keyByTeam = null;
  function keyTeammates(team) {
    if (!keyByTeam) {
      keyByTeam = {};
      for (const [pid, log] of Object.entries(raw.logs || {})) {
        const cur = log.filter((g) => g.team && (g.stats?.min || 0) > 0 && g.date >= seasonStart && g.date < todayStr);
        if (!cur.length) continue;
        const t = cur.at(-1).team, mine = cur.filter((g) => g.team === t);
        const nowTeam = info[pid]?.team || dump[pid]?.team || t;
        if (mine.length < INJ.games || nowTeam !== t) continue;
        const fpg = mine.reduce((s, g) => s + (fantasyPoints(g.stats, scoring) || 0), 0) / mine.length;
        const mpg = mine.reduce((s, g) => s + g.stats.min, 0) / mine.length;
        if (fpg >= INJ.fpg && mpg >= INJ.min) (keyByTeam[t] ||= []).push(pid);
      }
    }
    return keyByTeam[team] || [];
  }
  function sitsOn(pid, date) {
    const row = proj[pid]?.[date];
    if (row) return fantasyPoints(row.stats, scoring, { projected: true }) === null;
    const st = (info[pid] || dump[pid] || {}).injury_status;
    return st === "Out" || st === "IR" || st === "Suspended";
  }
  const keysOut = (team, date, self) => keyTeammates(team).filter((k) => k !== self && sitsOn(k, date)).length;

  const playerCache = {};
  function player(pid) {
    if (playerCache[pid]) return playerCache[pid];
    const meta = info[pid] || dump[pid] || {};
    const name = [meta.first_name, meta.last_name].filter(Boolean).join(" ") || meta.full_name || `Player ${pid}`;
    const team = meta.team || null;
    const injury = meta.injury_status || null;
    const teamDates = new Set((teamGames[team] || []).map((g) => g.date));

    // Calibrate the Rotowire projection to this player's actual results (shrunk, clipped).
    let A = 0, P = 0, n = 0; const ratios = [];
    for (const [d, row] of Object.entries(actual[pid] || {})) {
      const a = fantasyPoints(row.stats, scoring);
      const pr = proj[pid]?.[d] && fantasyPoints(proj[pid][d].stats, scoring, { projected: true });
      if (a !== null && pr > 5 && (row.stats.min || 0) > 0) { A += a; P += pr; n++; ratios.push(a / pr); }
    }
    const projVals = Object.values(proj[pid] || {}).map((r) => fantasyPoints(r.stats, scoring, { projected: true })).filter((v) => v > 0);
    const pBar = projVals.length ? projVals.reduce((s, v) => s + v, 0) / projVals.length : 0;
    const k = 3 * (pBar || 1);
    const ratio = pBar ? Math.min(Math.max((A + k) / (P + k), 0.75), 1.25) : 1;
    // His own scoring pattern: every logged game as a ratio to that season's average,
    // blended with a few prior games so a short log can't produce a wild shape.
    const log = (raw.logs?.[pid] || []).slice(-100);
    const fromLog = log.map((g) => ({ date: g.date, fp: fantasyPoints(g.stats, scoring) })).filter((g) => g.fp !== null);
    const logDates = new Set(fromLog.map((g) => g.date));
    for (const [d, row] of Object.entries(actual[pid] || {}))          // this week's games if the log lags
      if (!logDates.has(d) && (row.stats?.min || 0) > 0) fromLog.push({ date: d, fp: fantasyPoints(row.stats, scoring) });
    const history = fromLog.sort((a, b) => a.date.localeCompare(b.date));
    const shapeRatios = [];
    const bySeason = {};
    const seasonOf = (d) => (+d.slice(5, 7) >= 8 ? +d.slice(0, 4) : +d.slice(0, 4) - 1);   // Oct-Apr season = start year
    for (const g of history) (bySeason[seasonOf(g.date)] ||= []).push(g.fp);
    for (const fps of Object.values(bySeason)) {
      const m = fps.reduce((t, x) => t + x, 0) / fps.length;
      if (fps.length >= 3 && m > 5) fps.forEach((x) => shapeRatios.push(x / m));
    }
    const shape = buildShape(shapeRatios, { cvPrior: c.cvPrior });
    const cv = Math.sqrt(shape.reduce((t, r) => t + (r - 1) ** 2, 0) / shape.length);
    const histFps = history.map((g) => g.fp);

    // Per-minute inputs from this season's games (rate = points per minute; minutes = his recent load).
    const seasonNow = seasonOf(today);
    const minLog = log.filter((g) => seasonOf(g.date) === seasonNow && (g.stats?.min || 0) > 0)
      .map((g) => ({ fp: fantasyPoints(g.stats, scoring), min: g.stats.min })).filter((g) => g.fp !== null);
    for (const [d, row] of Object.entries(actual[pid] || {}))
      if (!logDates.has(d) && (row.stats?.min || 0) > 0) minLog.push({ fp: fantasyPoints(row.stats, scoring), min: row.stats.min });
    let pm = null;
    const rated = minLog.filter((g) => g.min >= 8);
    if (PM.on && rated.length >= 5) {
      const sumF = (a) => a.reduce((t, g) => t + g.fp, 0), sumM = (a) => a.reduce((t, g) => t + g.min, 0);
      const rateS = sumF(rated) / sumM(rated), l10 = rated.slice(-10), rate10 = sumF(l10) / sumM(l10);
      const recent = minLog.slice(-20).map((g) => g.min), minAvg = recent.reduce((t, x) => t + x, 0) / recent.length;
      const min10 = minLog.slice(-10).reduce((t, g) => t + g.min, 0) / Math.min(10, minLog.length);
      const rateRatios = rateS > 0 ? rated.map((g) => g.fp / g.min / rateS) : [];
      const ownMin = minAvg > 0 ? recent.map((x) => x / minAvg) : [];
      const shapes = {};
      pm = { rateS, rate10, min10, shapeFor: (t) => (shapes[t] ||= perMinuteShape(rateRatios, ownMin, t)) };
    }

    // Availability: every completed team game in his log, played or not.
    const seasonStart = raw.schedule.reduce((m, g) => (g.date < m ? g.date : m), "9999-12-31");
    const completed = new Set(raw.schedule.filter((g) => g.status === "complete").flatMap((g) => [`${g.home?.team}@${g.date}`, `${g.away?.team}@${g.date}`]));
    const availRows = (raw.logs?.[pid] || [])
      .filter((g) => g.date < seasonStart || completed.has(`${g.team}@${g.date}`))
      .map((g) => ({ date: g.date, team: g.team, played: !!(g.stats && (g.stats.min || 0) > 0) }));
    const avail = availRows.length ? availabilityProfile(availRows, seasonStart, availCfg) : null;
    const playedOn = new Map(availRows.map((g) => [g.date, g.played]));
    const pct = (x) => (histFps.length >= 5 ? percentileOf(x, histFps) : null);
    const actualAvg = (() => {
      const v = Object.values(actual[pid] || {}).filter((r) => (r.stats?.min || 0) > 0).map((r) => fantasyPoints(r.stats, scoring));
      return v.length ? v.reduce((s, x) => s + x, 0) / v.length : 0;
    })();

    // This week's games for his team.
    const games = (teamGames[team] || []).filter((g) => g.week === week).map((g) => {
      const row = actual[pid]?.[g.date];
      const prow = proj[pid]?.[g.date];
      const projFp = prow ? fantasyPoints(prow.stats, scoring, { projected: true }) : null;
      const fp = row ? fantasyPoints(row.stats, scoring) : null;
      const played = !!row && (row.stats?.min || 0) > 0;
      const projMin = prow?.stats?.sp ? prow.stats.sp / 60 : null;
      return { ...g, fp: g.status === "complete" ? (played ? fp : 0) : fp, played, projFp, projMin, projectedOut: !!prow && projFp === null, live: g.status !== "complete" && g.status !== "pre_game" };
    });

    const p = { pid, name, team, injury, pos: (meta.fantasy_positions || [meta.position]).filter(Boolean).join("/"),
      ratio, cv, shape, pm, pct, nHistory: histFps.length, actualAvg, pBar, games, teamDates, n,
      // one of his best games: the score at his top-20% mark (needs 5+ logged games)
      bigAt: histFps.length >= 5 ? [...histFps].sort((a, b) => a - b)[Math.min(histFps.length - 1, Math.floor(BIG_GAME * histFps.length))] : null,
      avail, playedOn, flagged: !!c.b2bFlags?.[pid],
      positions: (meta.fantasy_positions || [meta.position]).filter(Boolean) };
    playerCache[pid] = p;
    return p;
  }

  /** Remaining games as {mu, shape, p (+ linked-night fields), date, opp, why[]} for the stopping model. */
  function futureGames(p, afterDate, offset = 0, asOf = false) {
    // asOf: every game after afterDate, finished or not, as it looked beforehand (for "would he have locked it then?")
    const fut = p.games.filter((g) => g.date > afterDate && (asOf || g.status === "pre_game"));
    if (!fut.length) return [];
    // Did he play the day before the first remaining game? (matters if that was night 1 of a back-to-back)
    const dayBefore = shiftDay(fut[0].date, -1);
    const wk = p.games.find((g) => g.date === dayBefore);
    let prevPlayed;
    if (wk) prevPlayed = wk.status === "complete" ? wk.played : wk.live ? true : undefined;
    else if (p.playedOn.has(dayBefore)) prevPlayed = p.playedOn.get(dayBefore);
    const risks = gameSitRisks(p.avail, fut.map((g) => g.date), p.teamDates, {
      prevPlayed, flagged: p.flagged, injury: p.injury, offset, cfg: availCfg,
      extra: fut.map((g) => (g.projectedOut ? 0.85 : 0)),
    });
    const stacked = (d) => INJ.on && p.team && keysOut(p.team, d, p.pid) >= INJ.minOut;
    return fut.map((g, i) => {
      const s = stacked(g.date) ? { k: 1 + INJ.boost, up: INJ.up, keysOut: true } : null;
      const out = withStack(futureOne(g, i), s);
      return out;
    });
    function withStack(o, s) {
      if (!s) return o;
      const shape = widenUpside(o.shape, s.up), mu = o.mu * s.k;
      return { ...o, mu, shape, sigma: Math.max(cvOfShape(shape) * mu, 4), stacked: true };
    }
    function futureOne(g, i) {
      const base = g.projFp ?? (p.pBar || p.actualAvg);
      if (p.pm && base > 0) {
        // Half Sleeper's number, half his own rate x expected minutes; low projections nudged up;
        // the range comes from his per-minute and minutes swings for this projection tier.
        const expMin = g.projMin ? 0.5 * g.projMin + 0.5 * p.pm.min10 : p.pm.min10;
        let mu = 0.5 * base + 0.5 * (0.5 * p.pm.rate10 + 0.5 * p.pm.rateS) * expMin;
        if (base < PM.tiers[0]) mu += PM.lowShift * ((PM.tiers[0] - base) / PM.tiers[0]) * base;
        mu = Math.max(mu, 0);
        const shape = p.pm.shapeFor(pmTier(base));
        return { mu, sigma: Math.max(cvOfShape(shape) * mu, 4), shape, ...risks[i], date: g.date, tip: g.tip || null, opp: g.opp, home: g.home, pid: p.pid };
      }
      const mu = Math.max(base * p.ratio, 0);
      return { mu, sigma: Math.max(p.cv * mu, 4), shape: p.shape, ...risks[i], date: g.date, tip: g.tip || null, opp: g.opp, home: g.home, pid: p.pid };
    }
  }

  // ---------------------------------------------------------------- slots
  // raw.viewRosterId: look at the week from any team's side (another matchup in the league).
  const myRoster = (raw.viewRosterId != null && raw.rosters.find((r) => r.roster_id === raw.viewRosterId))
    || raw.rosters.find((r) => r.owner_id === myUserId || (r.co_owners || []).includes(myUserId));
  const myMatch = myRoster && raw.matchups.find((m) => m.roster_id === myRoster.roster_id);
  const oppMatch = myMatch && raw.matchups.find((m) => m.matchup_id === myMatch.matchup_id && m.roster_id !== myMatch.roster_id);
  const userName = (rid) => {
    const r = raw.rosters.find((x) => x.roster_id === rid);
    const u = r && raw.users.find((x) => x.user_id === r.owner_id);
    return u ? (u.metadata?.team_name || u.display_name) : `Team ${rid}`;
  };
  const slotLabels = (raw.league.roster_positions || []).filter((s) => !["BN", "IR", "TAXI"].includes(s));

  /** Sleeper's own projection (in your scoring) for his next game that hasn't finished. */
  function nextProjection(p) {
    const g = p.games.find((x) => x.status !== "complete");
    if (!g) return null;
    if (g.projFp !== null && g.projFp !== undefined) return g.projFp;
    return g.projectedOut ? 0 : (p.pBar || p.actualAvg || 0);
  }

  function slotsFor(match) {
    if (!match) return [];
    return match.starters.map((pid, i) => {
      const label = slotLabels[i] || "UTIL";
      if (!pid || pid === "0") return { i, label, empty: true, value: { mean: 0, variance: 0 }, kind: "empty" };
      const p = player(pid);
      const shown = match.starters_points?.[i] ?? 0;
      // Sleeper's public data never says whether a slot is locked: during the week a slot shows the
      // player's latest game (locks are applied only when the week is finalized). So locks come from
      // the viewer's marks, and otherwise from a guess (below), the same for both teams.
      //   mark = a game date (locked that game) | "locked" (his latest) | "open" (not locked so far)
      //        | "after:DATE" (on the bench through DATE: those games can't count)
      //        | "pass:DATE"  (not locked through DATE: those lock windows are closed)
      const mark = marks[pid];
      const closed = typeof mark === "string" && /^(after|pass):/.test(mark) ? mark.slice(mark.indexOf(":") + 1) : null;
      const benchedThrough = typeof mark === "string" && mark.startsWith("after:") ? closed : null;
      const allDone = p.games.filter((g) => g.status === "complete");
      const done = closed ? allDone.filter((g) => g.date > closed) : allDone;
      const lastDone = done[done.length - 1];
      const liveGame = p.games.find((g) => g.live);
      const nextGame = p.games.find((g) => g.status === "pre_game");
      const lockable = done.filter((g) => g.played);
      const s = { i, label, pid, p, shown, liveGame, nextGame, lastDone, mark, markKey: pid, lockable, completed: allDone, benchedThrough, passedThrough: benchedThrough ? null : closed, nextProj: nextProjection(p) };
      const markedGame = !mark || mark === "open" || closed ? null : mark === "locked" ? lockable.at(-1) : lockable.find((g) => g.date === mark);
      const userOpen = mark === "open" || !!benchedThrough;

      if (markedGame) {
        Object.assign(s, { kind: "locked", certain: true, manual: true, lockedGame: markedGame, value: { mean: markedGame.fp, variance: 0 } });
        return s;
      }
      // Games whose lock window has closed (his next game has started). Nobody told us whether they
      // were locked, so assume a sensible manager: he locked the first one that beat what the rest of
      // his week was worth at the time.
      const closedGames = liveGame ? done : done.slice(0, -1);
      if (mark !== "open") for (const g of closedGames) {
        if (!g.played || !(g.fp > 0)) continue;
        const after = futureGames(p, g.date, 0, true);
        const bar = after.length ? slotValue(after) : 0;
        if (after.length && g.fp >= bar) {
          Object.assign(s, { kind: "assumed-locked", guess: true, lockedGame: g, score: g.fp, guessBar: bar, pctScore: p.pct(g.fp), value: { mean: g.fp, variance: 0 } });
          return s;
        }
      }
      if (liveGame) {
        const after = futureGames(p, liveGame.date, 1);
        // The live game becomes a decision once it ends; model it as one more game.
        const liveMu = Math.max((liveGame.projFp ?? p.pBar) * p.ratio, 0);
        const games = [{ mu: liveMu, sigma: Math.max(p.cv * liveMu, 4), shape: p.shape, p: 0.02, date: liveGame.date, opp: liveGame.opp }, ...after];
        Object.assign(s, { kind: "live", liveFp: liveGame.fp ?? 0, after, value: slotMoments(games), games });
      } else if (!lastDone) {
        const games = futureGames(p, "0000-00-00");
        Object.assign(s, { kind: games.length ? "open" : "none", games, value: slotMoments(games) });
      } else {
        const rem = futureGames(p, lastDone.date);
        if (!rem.length) {
          Object.assign(s, { kind: "final", value: { mean: lastDone.fp, variance: 0 } });
        } else if (!lastDone.played) {
          // He sat his latest game: nobody locks a 0, the slot just stays open.
          Object.assign(s, { kind: "open", games: rem, value: slotMoments(rem) });
        } else {
          // His latest game, still lockable until his next game tips off.
          const bar = slotValue(rem);
          Object.assign(s, { ambiguous: true, score: lastDone.fp, games: rem, bar,
            pctScore: p.pct(lastDone.fp), pctBar: p.pct(bar) });
          // A decision for whichever team owns him. "Not locked" (mark "open") means it isn't locked:
          // the model then counts the slot as passed, on either side.
          Object.assign(s, { kind: "pending", forcedPass: userOpen, value: slotMoments(rem) });
        }
      }
      if (userOpen && s.kind !== "pending" && s.kind !== "final") s.manual = true;
      return s;
    });
  }

  /** Bench players: not counted, but shown so swaps are easy to spot. */
  function benchFor(match) {
    if (!match) return [];
    const starters = new Set(match.starters || []);
    return (match.players || []).filter((pid) => pid && !starters.has(pid)).map((pid) => {
      const p = player(pid);
      return { pid, p, points: match.players_points?.[pid] ?? 0, nextProj: nextProjection(p) };
    }).sort((a, b) => (b.nextProj ?? -1) - (a.nextProj ?? -1));
  }

  const oppRoster = oppMatch && raw.rosters.find((r) => r.roster_id === oppMatch.roster_id);
  const mySlots = slotsFor(myMatch);
  const oppSlots = slotsFor(oppMatch);
  const yesterday = shiftDay(today, -1);
  const useMatchup = c.mode === "win" && oppSlots.length > 0;

  /** Swap candidates for one team: players in open slots + (optionally) bench players with games left. */
  function swapCandidates(slots, match, roster, openKinds, bench = true) {
    const reserveIds = new Set(roster?.reserve || []);
    const out = [];
    for (const s of slots) {
      if (!openKinds.has(s.kind) || !s.p) continue;
      const games = s.games || futureGames(s.p, yesterday);
      // A starter only ever plays for his own slot: his games never count toward another slot's
      // remaining chances (no starter-to-starter late swaps or reshuffles). Bench players can fill any slot they fit.
      out.push({ key: s.pid, p: s.p, positions: [], games, value: slotValue(games), from: s.label, starter: true });
    }
    if (bench) for (const pid of match ? (match.players || []) : []) {
      if (!pid || match.starters.includes(pid) || reserveIds.has(pid)) continue;
      const bp = player(pid);
      const games = futureGames(bp, yesterday);
      if (games.length) out.push({ key: pid, p: bp, positions: bp.positions, games, value: slotValue(games), from: "bench", starter: false });
    }
    return out;
  }

  // ---------------------------------------------------------------- team plans
  // Both teams go through exactly the same steps, so the matchup reads the same from either
  // side (your win % + theirs = 100%). Only what's displayed differs.
  //  1. prepare: each open slot's best holder for the rest of the week (bench swaps, level 1),
  //     and each just-finished game's value if passed (with the bench available).
  //  2. decide:  lock or pass each just-finished game, against the other team's step-1 values.
  //  3. finish:  re-plan with the locked slots taken out; list the swaps.
  const OPEN = new Set(["pending", "open", "none", "final", "empty"]);
  function prepare(slots, match, roster, bench) {
    const candidates = swapCandidates(slots, match, roster, OPEN, bench);
    const byKey = new Map(candidates.map((x) => [x.key, x]));
    const planRows = (lockedKeys = new Set()) => slots.filter((s) => OPEN.has(s.kind) && !lockedKeys.has(s.i)).map((s) => ({
      key: s.i, label: s.label, current: s.pid || null,
      keepScore: s.kind === "pending" ? (s.forcedPass ? null : s.score) : s.kind === "final" ? s.value.mean : null,
    }));
    // One player per slot: passing keeps the slot for his own remaining games, or for a bench player
    // who'd replace him outright for the rest of the week if that's worth more. No late-swap backups:
    // another player's games never count as a fallback behind his.
    const firstPlan = planSlots(planRows(), candidates);
    for (const s of slots) if (s.kind === "pending") {
      const { assign } = firstPlan.openValue(s.i);
      const occ = byKey.get(assign[s.i]) || byKey.get(s.pid);
      s.contGames = occ ? chainOf([occ]) : [];
      s.contBy = occ && occ.key !== s.pid ? occ : null;
      s.value = !s.forcedPass && s.score >= slotValue(s.contGames) ? { mean: s.score, variance: 0 } : slotMoments(s.contGames);
    }
    return { slots, candidates, byKey, planRows };
  }
  // Safety cushion (setting): a number of points, or "auto" = the biggest swing one of the other
  // team's open slots can still make (its standard deviation).
  const cushionAgainst = (theirSlots) => {
    if (!useMatchup) return 0;
    if (c.cushion === "auto") return sdMax(theirSlots);
    return Math.max(Number(c.cushion) || 0, 0);
  };
  function decide(t, theirs, cushion, pointsOnly = false) {
    t.cushion = cushion;
    for (const s of t.slots) {
      if (s.kind !== "pending") continue;
      const others = t.slots.filter((o) => o !== s).map((o) => o.value);
      const vs = useMatchup && !pointsOnly && theirs;
      s.call = lockCall(s.score, s.contGames, vs ? others : null, vs ? theirs : null, cushion);
      // Keep a big game: a top-20% game for him is locked even when riding looks better on paper.
      // Backtested over every past call in the league: riding those lost more often than not.
      if (s.call.verdict === "PASS" && !s.forcedPass && s.p.bigAt != null && s.score >= s.p.bigAt) s.call = { ...s.call, verdict: "LOCK", bigGame: true };
      s.bar = s.call.bar;
      s.value = s.call.verdict === "LOCK" && !s.forcedPass ? { mean: s.score, variance: 0 } : slotMoments(s.contGames);
    }
  }
  function finish(t) {
    const { slots, candidates, byKey, planRows } = t;
    const lockedNow = new Set(slots.filter((s) => s.kind === "pending" && s.call.verdict === "LOCK" && !s.forcedPass).map((s) => s.i));
    const lockedPlayers = new Set(slots.filter((s) => lockedNow.has(s.i)).map((s) => s.pid));
    const free = candidates.filter((x) => !lockedPlayers.has(x.key));
    const plan = planSlots(planRows(lockedNow), free);
    const rows = planRows(lockedNow);
    // One player per slot for the rest of the week (no late-swap backups).
    const groups = Object.fromEntries(rows.filter((r) => !plan.keep[r.key]).map((r) => [r.key, plan.assign[r.key] ? [byKey.get(plan.assign[r.key])] : []]));
    // Which slot to lock him in. A locked player holds his slot all week, so try every slot he can
    // fill (its player moves into the one he leaves), re-plan the rest of the week each way, and pick
    // the best; on a tie, the most specific slot, so flexible ones (UTIL, G, F) stay open.
    const posOf = (pid) => slots.find((x) => x.pid === pid)?.p?.positions || byKey.get(pid)?.positions || [];
    const nameOf = (pid) => byKey.get(pid)?.p?.name || slots.find((x) => x.pid === pid)?.p?.name || pid;
    const bestLockSlot = (s, rowsLeft, candLeft) => {
      const r = chooseLockSlot({ key: s.i, label: s.label, positions: s.p?.positions }, rowsLeft, candLeft, posOf);
      if (!r) return null;
      return { ...r, from: s.label,
        moves: r.moved ? { pid: r.moved, name: nameOf(r.moved), to: r.movedTo === s.i ? s.label : rowsLeft.find((x) => x.key === r.movedTo)?.label || "bench" } : null,
        opens: r.newcomer ? { pid: r.newcomer, name: nameOf(r.newcomer) } : null };
    };
    // Several locks at once can't all take the same slot: place them one at a time, the biggest gain
    // first (then the biggest flexibility gain), each on the lineup the earlier ones leave.
    let lockRows = rows;
    const toPlace = slots.filter((s) => lockedNow.has(s.i));
    while (toPlace.length) {
      const recs = toPlace.map((s) => ({ s, r: bestLockSlot(s, lockRows, free) }));
      const pick = recs.filter((x) => x.r).sort((a, b) => b.r.gain - a.r.gain || (a.r.reason === "flex" ? 0 : 1))[0];
      if (!pick) break;
      pick.s.lockInto = pick.r;
      const alt = lockRows.find((r) => r.key === pick.r.key);
      const occFits = !!alt.current && canFill(pick.s.label, posOf(alt.current));
      lockRows = [...lockRows.filter((r) => r.key !== alt.key),
        { key: pick.s.i, label: pick.s.label, current: occFits ? alt.current : null, keepScore: occFits ? alt.keepScore : null }];
      toPlace.splice(toPlace.indexOf(pick.s), 1);
    }
    // tonight's "lock if he scores ≥ …": where to lock him if he does (on the lineup after the locks above)
    for (const s of slots) {
      if (lockedNow.has(s.i) || !s.p || !OPEN.has(s.kind) && s.kind !== "live") continue;
      if (!(s.kind === "live" || s.games?.[0]?.date === today)) continue;
      const moved = lockRows.find((r) => r.key === s.i && r.current !== s.pid);
      if (moved || !lockRows.some((r) => r.key === s.i) && s.kind !== "live") continue;   // his slot was taken by a lock above
      s.lockIntoTonight = bestLockSlot(s, lockRows.filter((r) => r.key !== s.i), free.filter((x) => x.key !== s.pid));
    }
    const swaps = [];
    for (const s of slots) {
      if (!OPEN.has(s.kind) || lockedNow.has(s.i)) continue;
      const occ = byKey.get(plan.assign[s.i]) || null;
      const keepNow = plan.keep[s.i];
      const chain = keepNow ? null : chainOf(groups[s.i] || []);
      if (chain?.length) {
        // the slot's plan for the rest of the week, with the score that makes each game worth locking
        const bars = lockBars(chain);
        s.chain = chain;
        s.plan = chain.map((g, k) => ({ who: g.who, name: g.whoName, date: g.date, tip: g.tip, mu: g.mu, p: g.p, bar: bars[k] ?? null }));
        s.planPlayers = [...new Set(chain.map((g) => g.who))];
      }
      if (occ && occ.key !== s.pid) {
        s.swapIn = occ;
        s.value = chain?.length ? slotMoments(chain) : slotMoments(occ.games);
        const without = s.kind === "pending" ? slotValue(s.games) : s.kind === "final" ? s.value.mean : (byKey.get(s.pid)?.value ?? 0);
        const stay = s.kind === "final" ? s.lastDone?.fp ?? 0 : s.kind === "pending" ? slotValue(s.games) : (byKey.get(s.pid)?.value ?? 0);
        const gain = occ.value - Math.max(stay, 0);
        // Games the current player still gets before the incoming player's first game: no need to
        // swap yet. Let him play them, lock a big one, and only swap if he falls short.
        const deadline = occ.games[0]?.date;
        const keepFirst = s.p ? (s.games || []).filter((g) => deadline && g.date < deadline) : [];
        if (gain >= 1) swaps.push({ slot: s, into: occ, out: s.p || null, gain, deadline, without, keepFirst });
      } else if (keepNow && s.kind === "final") {
        s.value = { mean: s.lastDone?.fp ?? s.value.mean, variance: 0 };
      } else if (chain?.length && s.kind !== "final") {
        s.value = slotMoments(chain);                 // he stays, with late-swap options behind him
      } else if (!occ && s.kind !== "final") {
        s.value = { mean: 0, variance: 0 };
      }
    }
    swaps.sort((a, b) => (a.deadline || "").localeCompare(b.deadline || "") || b.gain - a.gain);
    return { plan, swaps };
  }

  // Opponent bench swaps are a setting (on by default). Turned off, his bench is ignored and
  // the two sides no longer mirror each other exactly.
  // Each team's full plan when it simply maximizes points (locks, swaps, late swaps): the other team's
  // win-aware calls are made against this, not against a team that never swaps.
  const fullPlan = (slots, match, roster, bench) => {
    const clone = slots.map((s) => ({ ...s }));
    const t = prepare(clone, match, roster, bench);
    decide(t, null, 0, true);
    finish(t);
    return clone;
  };
  const evMineSlots = fullPlan(mySlots, myMatch, myRoster, true);
  const evOppSlots = fullPlan(oppSlots, oppMatch, oppRoster, !!c.oppSwaps);
  const evMine = evMineSlots.map((s) => s.value), evOpp = evOppSlots.map((s) => s.value);
  const sdMax = (xs) => Math.max(0, ...xs.map((x) => Math.sqrt(Math.max(x.value?.variance || 0, 0))));
  const mine = prepare(mySlots, myMatch, myRoster, true);
  const opp = prepare(oppSlots, oppMatch, oppRoster, !!c.oppSwaps);
  decide(mine, evOpp, cushionAgainst(evOppSlots));
  decide(opp, evMine, cushionAgainst(evMineSlots));
  const { plan, swaps } = finish(mine);
  const { swaps: oppSwaps } = finish(opp);
  const { candidates } = mine;
  // The opponent's just-finished games are shown as guesses of what he'll do.
  for (const s of oppSlots) if (s.kind === "pending") {
    if (s.forcedPass) { s.kind = "open"; s.manual = true; }
    else s.kind = s.call.verdict === "LOCK" ? "assumed-locked" : "assumed-open";
  }
  const theirs = oppSlots.map((s) => s.value);

  // Tonight's bars: the score that should be locked when tonight's game ends.
  // Passing keeps the slot open for his later games or for a free bench player.
  const usedBench = new Set(Object.values(plan.assign).filter(Boolean));
  for (const s of mySlots) {
    const tonight = s.kind === "live" ? s.liveGame : (s.kind === "open" || s.kind === "pending") && s.games?.[0]?.date === today ? s.games[0] : null;
    if (!tonight) continue;
    let after, afterBy = null;
    const k = s.chain ? s.chain.findIndex((g) => g.who === s.pid && g.date === today) : -1;
    if (k >= 0) {
      // his game tonight is a step in the slot's plan: passing means the rest of the plan
      after = s.chain.slice(k + 1);
      const nextWho = after.find((g) => g.who !== s.pid)?.who;
      afterBy = nextWho ? candidates.find((x) => x.key === nextWho) || null : null;
    } else {
      // A planned swap whose incoming player starts later: he still plays tonight, and the swap is his
      // replacement afterwards. Otherwise his own later games, or a free bench player who'd replace him.
      if (s.swapIn && !(s.swapIn.games[0]?.date > today)) continue;
      after = s.swapIn ? s.swapIn.games : s.kind === "live" ? s.after : s.games.slice(1);
      afterBy = s.swapIn || null;
      for (const x of candidates) {
        if (s.swapIn || x.starter || usedBench.has(x.key) || !canFill(s.label, x.positions)) continue;
        const later = x.games.filter((g) => g.date > today);
        if (later.length && slotValue(later) > slotValue(after)) { after = later; afterBy = x; }
      }
    }
    s.tonight = { date: today, opp: tonight.opp, after, afterBy, final: after.length === 0 };
    if (!after.length) continue;
    s.tonight.evBar = slotValue(after);
    s.tonight.bar = s.tonight.evBar;
    if (useMatchup) {
      const others = mySlots.filter((o) => o !== s).map((o) => o.value);
      s.tonight.bar = matchupBar(after, others, theirs, mine.cushion) ?? s.tonight.evBar;
    }
    if (s.p.bigAt != null && s.tonight.bar > s.p.bigAt) { s.tonight.bar = s.p.bigAt; s.tonight.bigCap = true; }   // a top-20% game is always worth keeping
    s.tonight.pctBar = s.p.pct(s.tonight.bar);
  }

  // Safety net, not part of any call: if a starter is ruled out of his last game of the week, the slot
  // would score 0. Name the best bench player who fits the slot and still plays after that tip-off.
  const tipKey = (g) => `${g.date} ${g.tip ? g.tip.slice(11, 16) : "99:99"}`;
  for (const s of mySlots) {
    if (s.swapIn || !s.p || !["open", "pending", "live"].includes(s.kind)) continue;
    const own = s.kind === "live" ? [s.liveGame, ...(s.after || [])] : s.games || [];
    const last = own.at(-1);
    if (!last) continue;
    let best = null;
    for (const x of candidates) {
      if (x.starter || !canFill(s.label, x.positions)) continue;
      const g = x.games.find((h) => h.date > last.date || (h.date === last.date && last.tip && h.tip && h.tip > last.tip));
      if (!g || (g.p ?? 0) >= 0.5) continue;                       // ruled out / likely out himself: no use
      const ev = (1 - (g.p ?? 0)) * g.mu;
      if (ev >= 5 && (!best || (usedBench.has(best.x.key) && !usedBench.has(x.key)) || (usedBench.has(best.x.key) === usedBench.has(x.key) && ev > best.ev))) best = { x, g, ev };
    }
    if (best) s.ifOut = { date: last.date, tip: last.tip || null, by: best.x, game: best.g };
  }

  const myValues = mySlots.map((s) => s.value);
  const win = oppSlots.length ? winProbability(myValues, theirs) : null;
  const sum = (arr) => arr.reduce((t, v) => t + v.mean, 0);
  // "next" basis: any slot not locked counts Sleeper's projection for his next game
  // (or the game he's playing now); locked and finished slots count their score.
  const slotShown = (x) => {
    if (x.swapIn) return nextProjection(x.swapIn.p) ?? x.value.mean;
    if (x.kind === "locked" || x.kind === "final" || x.kind === "assumed-locked" || x.kind === "empty") return x.value.mean;
    if (x.kind === "none") return 0;
    // Your undecided slot: follow the call (locking it counts tonight's score) unless you said "Not locked".
    if (x.kind === "pending" && x.mark !== "open" && x.call?.verdict === "LOCK") return x.score;
    return x.nextProj ?? x.value.mean;
  };
  for (const x of [...mySlots, ...oppSlots]) x.shownProj = c.projBasis === "smart" ? x.value.mean : slotShown(x);
  const projOf = (slots) => slots.reduce((t, x) => t + x.shownProj, 0);
  // Banked: scores that can't change any more (locks you entered, finished slots nobody will swap into).
  const banked = (slots) => slots.filter((x) => (x.kind === "locked" && x.certain) || (x.kind === "final" && !x.swapIn)).reduce((t, x) => t + (x.kind === "final" ? (x.lastDone?.fp ?? 0) : x.value.mean), 0);
  // Score now, as the Sleeper app shows it: a locked slot shows its locked game (Sleeper's public data
  // shows his latest game instead), a finished slot its last game, anything else its latest game.
  const nowScore = (x) => {
    if (x.kind === "locked" || x.kind === "assumed-locked") return x.lockedGame?.fp ?? x.score ?? x.value.mean;
    if (x.kind === "final") return x.lastDone?.fp ?? 0;
    if (x.kind === "live") return x.liveFp ?? 0;
    // Sleeper's public slot scores are unreliable for Lock-In (different servers return different, wrong
    // combinations), so the score comes from his own game stats: his latest game this week.
    return x.lastDone?.fp ?? 0;
  };
  for (const x of [...mySlots, ...oppSlots]) x.now = nowScore(x);
  const pointsOf = (slots) => slots.reduce((t, x) => t + (x.now || 0), 0);
  return {
    week, weekDates, today, scoring, mode: useMatchup ? "win" : "ev", projBasis: c.projBasis,
    me: myMatch && { rosterId: myMatch.roster_id, name: userName(myMatch.roster_id), points: pointsOf(mySlots), sleeperPoints: myMatch.points, proj: projOf(mySlots), banked: banked(mySlots), slots: mySlots, bench: benchFor(myMatch) },
    opp: oppMatch && { rosterId: oppMatch.roster_id, name: userName(oppMatch.roster_id), points: pointsOf(oppSlots), sleeperPoints: oppMatch.points, proj: projOf(oppSlots), banked: banked(oppSlots), slots: oppSlots, bench: benchFor(oppMatch) },
    win, cushion: mine.cushion, autoCushion: useMatchup ? sdMax(evOppSlots) : 0, missingRoster: !myRoster, noMatchup: !!myRoster && !oppMatch, swaps, oppSwaps, oppSwapsModeled: !!c.oppSwaps,
    whatIf(slot, score) {
      const others = mySlots.filter((o) => o !== slot).map((o) => o.value);
      return lockCall(score, slot.tonight?.after || slot.contGames || slot.games || [], useMatchup ? others : null, useMatchup ? theirs : null, mine.cushion);
    },
  };
}

/** Accepts current marks plus the two older formats (a Set of "pid@date", or {"pid@date": "locked"|"open"}). */
export function normalizeMarks(marks) {
  if (!marks) return {};
  const entries = marks instanceof Set ? [...marks].map((k) => [k, "locked"]) : Object.entries(marks);
  const out = {};
  for (const [k, v] of entries) {
    const at = k.indexOf("@");
    if (at === -1) { out[k] = v; continue; }
    const pid = k.slice(0, at), date = k.slice(at + 1);
    out[pid] = v === "open" ? "open" : date;
  }
  return out;
}

/** Lowest score worth locking when the matchup is taken into account (bisection). */
export function matchupBar(games, others, theirs, cushion = 0) {
  const decide = (x) => lockCall(x, games, others, theirs, cushion);
  let lo = -10, hi = 160;
  if (decide(hi).verdict !== "LOCK") return null;
  if (decide(lo).verdict === "LOCK") return lo;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (decide(mid).verdict === "LOCK") hi = mid; else lo = mid;
  }
  return hi;
}
