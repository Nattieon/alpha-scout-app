import test from "node:test";
import assert from "node:assert/strict";
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const { rankPlayers, autoMinGames } = await import("../js/rankings.js");

const P = (pid, fps, start = 20) => ({ pid, name: pid, team: "T", pos: ["PG"], games: fps.map((fp, i) => [`2026-10-${String(start + i).padStart(2, "0")}`, fp, 30]) });

test("ranks by points per game; a short hot streak needs the minimum games", () => {
  const players = [P("steady", [50, 52, 48, 50, 50]), P("streak", [90, 85]), P("bench", [10, 12, 8, 9, 11])];
  const { list, hidden } = rankPlayers(players, { minGames: 3 });
  assert.deepEqual(list.map((r) => r.pid), ["steady", "bench"]);
  assert.equal(hidden, 1);
  assert.equal(list[0].rank, 1);
  assert.equal(list[0].pg, 50);
  assert.equal(rankPlayers(players, { minGames: 1 }).list[0].pid, "streak");
});

test("season total ranks volume; asOf ranks as of an earlier date", () => {
  const players = [P("many", [40, 40, 40, 40]), P("few", [60, 60])];
  assert.equal(rankPlayers(players, { by: "total" }).list[0].pid, "many");     // 160 vs 120
  assert.equal(rankPlayers(players, { by: "pg" }).list[0].pid, "few");
  const early = rankPlayers([P("late", [30, 30, 100, 100]), P("even", [50, 50, 50, 50])], { asOf: "2026-10-21" });
  assert.equal(early.list[0].pid, "even");                                       // late's big games hadn't happened
});

test("automatic minimum: 40% of a typical team's games, at least 1", () => {
  assert.equal(autoMinGames(0), 1);
  assert.equal(autoMinGames(2), 1);
  assert.equal(autoMinGames(15), 6);
});

test("NBA team totals in Sleeper's stats are not players", async () => {
  const S = await import("../js/sleeper.js");
  const { seasonPlayers } = await import("../js/rankings.js");
  const rows = [
    { player_id: "LAL", date: "2026-10-21", game_id: "g1", team: "LAL", stats: { min: 240, pts: 120 }, player: { first_name: "Los Angeles", last_name: "Lakers", fantasy_positions: ["TEAM"] } },
    { player_id: "1234", date: "2026-10-21", game_id: "g1", team: "LAL", stats: { min: 30, pts: 20 }, player: { first_name: "A", last_name: "Player", fantasy_positions: ["PG"] } },
  ];
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (url.includes("/state/") ? { league_season: "2026", week: 1 } : url.includes("/schedule/") ? [{ game_id: "g1", week: 1, date: "2026-10-21", status: "complete", home: { team: "LAL" }, away: { team: "BOS" } }] : rows) });
  const d = await seasonPlayers({ pts: 1 }, { fresh: true });
  assert.deepEqual(d.players.map((p) => p.pid), ["1234"]);
});

test("Lock-In value: a spiky player outranks a steady one with the same average", async () => {
  const { lockPool, spikeFactor } = await import("../js/rankings.js");
  const steady = P("steady", [48, 50, 52, 49, 51, 50, 50, 48, 52, 50]);
  const spiky = P("spiky", [30, 90, 35, 40, 85, 30, 45, 40, 70, 35]);
  const { list, typicalSpike } = rankPlayers([steady, spiky], { by: "lock" });
  assert.deepEqual(list.map((r) => r.pid), ["spiky", "steady"]);
  assert.ok(list[0].spike > typicalSpike && typicalSpike > list[1].spike);
  assert.equal(list[0].lock, list[0].pg * list[0].spike);
  // with no games of his own, a player gets the league's typical factor
  const pool = lockPool([steady.games.map((g) => g[1]), spiky.games.map((g) => g[1])]);
  assert.ok(Math.abs(spikeFactor([], pool) - pool.typical) < 1e-12);
  // ranking by points per game is unchanged (tie on average falls back to total)
  assert.equal(rankPlayers([steady, spiky], { by: "pg" }).list.length, 2);
});

test("Lock-In pool: deep-bench players don't inflate everyone's spike factor", async () => {
  const { lockPool, LOCK_POOL_TOP } = await import("../js/rankings.js");
  const starters = Array.from({ length: LOCK_POOL_TOP }, (_, i) => [50 + (i % 7), 45, 55, 48, 52, 50, 47, 53]);
  const bench = Array.from({ length: 200 }, () => [5, 40, 3, 30, 4, 2, 35, 6]);   // 15-point guys who sometimes score 40
  assert.equal(lockPool([...starters, ...bench]).typical, lockPool(starters).typical);
});
