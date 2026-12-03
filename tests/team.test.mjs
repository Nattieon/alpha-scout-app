import test from "node:test";
import assert from "node:assert/strict";
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const { fits, bestLineup, analyzeLeague, CEILING, DEAD } = await import("../js/team.js");

const SLOTS = ["PG", "SG", "G", "SF", "PF", "F", "C", "UTIL", "UTIL", "UTIL"];
const R = (pid, pos, lock, pg = lock * 0.8, games = []) => ({ pid, name: pid, team: "T", pos, lock, pg, spike: lock / pg, gp: games.length, games });

test("slot eligibility: G takes PG/SG, F takes SF/PF, UTIL takes anyone", () => {
  assert.ok(fits(["PG"], "G") && fits(["SG"], "G") && !fits(["SF"], "G"));
  assert.ok(fits(["PF"], "F") && !fits(["C"], "F"));
  assert.ok(fits(["C"], "UTIL") && fits(["C"], "C") && !fits(["PF"], "C"));
});

test("best lineup is the true maximum (checked by brute force on a small case)", () => {
  const slots = ["PG", "C", "UTIL"];
  const rows = [R("a", ["PG", "C"], 60), R("b", ["PG"], 50), R("c", ["C"], 45), R("d", ["SF"], 55)];
  const got = bestLineup(rows, slots).reduce((s, x) => s + (x.p?.lock || 0), 0);
  // brute force over every assignment
  let best = 0;
  const go = (i, used, sum) => {
    if (i === slots.length) { best = Math.max(best, sum); return; }
    go(i + 1, used, sum);
    for (const r of rows) if (!used.has(r.pid) && fits(r.pos, slots[i])) go(i + 1, new Set([...used, r.pid]), sum + r.lock);
  };
  go(0, new Set(), 0);
  assert.equal(got, best);
  assert.equal(got, 165);   // b at PG, a at C, d at UTIL
});

test("injured and IR players sit out; ranks and league averages are filled in", () => {
  const games = (hi) => Array.from({ length: 10 }, (_, i) => ["2026-11-01", i < hi ? CEILING + 5 : DEAD + 5, 30]);
  const team = (id, base, hi) => Array.from({ length: 12 }, (_, i) => R(`${id}${i}`, ["PG", "SG", "SF", "PF", "C"][i % 5], base - i, (base - i) * 0.8, games(hi)));
  const A = team("a", 70, 5), B = team("b", 60, 1);
  const rosters = [
    { roster_id: 1, players: A.map((r) => r.pid), reserve: [] },
    { roster_id: 2, players: B.map((r) => r.pid), reserve: ["b0"] },
  ];
  const { teams, slotMedian } = analyzeLeague({ players: [...A, ...B], rosters, slots: SLOTS, status: { a0: "Out", a1: "Questionable" } });
  const [ta, tb] = teams;
  assert.ok(!ta.lineup.some((x) => x.p?.pid === "a0"), "Out player left out");
  assert.ok(ta.lineup.some((x) => x.p?.pid === "a1"), "Questionable player still counts");
  assert.ok(!tb.lineup.some((x) => x.p?.pid === "b0"), "IR player left out");
  assert.deepEqual(ta.out.map((o) => o.pid), ["a0"]);
  assert.equal(ta.lockSumRank, 1); assert.equal(tb.lockSumRank, 2);
  assert.ok(ta.pops > tb.pops && ta.popsRank === 1);
  assert.equal(slotMedian.length, SLOTS.length);
  // half the games at 60+: chance of at least one in 3 games = 1 - 0.5^3
  assert.ok(Math.abs(ta.lineup[0].shape.popWeek - (1 - 0.5 ** 3)) < 1e-9);
  assert.equal(ta.lineup[0].shape.deadWeek, 0);
});
