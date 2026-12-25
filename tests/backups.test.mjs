import test from "node:test";
import assert from "node:assert/strict";
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const { backupSplits, teamDatesOf, MIN_SAMPLE } = await import("../js/backups.js");

const days = (n, from = 1) => Array.from({ length: n }, (_, i) => `2026-11-${String(from + i).padStart(2, "0")}`);
const P = (pid, games) => ({ pid, name: pid, team: "AAA", pos: ["G"], games });
const G = (d, fp, min, team = "AAA") => [d, fp, min, team];

test("team game dates come from completed games only", () => {
  const t = teamDatesOf([
    { status: "complete", date: "2026-11-01", home: { team: "AAA" }, away: { team: "BBB" } },
    { status: "pre_game", date: "2026-11-03", home: { team: "AAA" }, away: { team: "CCC" } },
  ]);
  assert.deepEqual(t, { AAA: ["2026-11-01"], BBB: ["2026-11-01"] });
});

test("one teammate soaks up the minutes: 'takes the role'", () => {
  const D = days(16);
  const on = D.slice(0, 10), off = D.slice(10);
  const star = P("star", on.map((d) => G(d, 50, 34)));
  const backup = P("backup", [...on.map((d) => G(d, 18, 16)), ...off.map((d) => G(d, 42, 33))]);
  const other = P("other", D.map((d) => G(d, 25, 25)));
  const [r] = backupSplits([star, backup, other], { AAA: D });
  assert.equal(r.x.pid, "star");
  assert.equal(r.x.missed, 6);
  assert.equal(r.mates[0].pid, "backup");
  assert.equal(Math.round(r.mates[0].gainFp), 24);
  assert.equal(Math.round(r.mates[0].gainMin), 17);
  assert.equal(r.tag, "clear");
});

test("minutes split between two teammates: 'shared' (the backup-center case)", () => {
  const D = days(16);
  const on = D.slice(0, 10), off = D.slice(10);
  const star = P("star", on.map((d) => G(d, 45, 32)));
  const a = P("a", [...on.map((d) => G(d, 15, 14)), ...off.map((d) => G(d, 27, 26))]);
  const b = P("b", [...on.map((d) => G(d, 14, 14)), ...off.map((d) => G(d, 25, 25))]);
  const [r] = backupSplits([star, a, b], { AAA: D });
  assert.equal(r.tag, "shared");
});

test("too few games without him: 'few'", () => {
  const D = days(12);
  const on = D.slice(0, 10), off = D.slice(10);   // 2 games missed
  assert.ok(off.length < MIN_SAMPLE);
  const star = P("star", on.map((d) => G(d, 45, 32)));
  const y = P("y", D.map((d) => G(d, 30, 30)));
  const [r] = backupSplits([star, y], { AAA: D });
  assert.equal(r.tag, "few");
});

test("bench players are left out; a star who never missed is listed with blank candidates", () => {
  const D = days(12);
  const ironman = P("ironman", D.map((d) => G(d, 50, 35)));
  const bench = P("bench", D.slice(0, 9).map((d) => G(d, 15, 12)));
  const rows = backupSplits([ironman, bench], { AAA: D });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].x.pid, "ironman");
  assert.equal(rows[0].tag, "none");
  assert.equal(rows[0].mates[0].pid, "bench");
  assert.equal(rows[0].mates[0].wo.n, 0);          // no games without him: shown blank
  assert.equal(rows[0].mates[0].wo.fp, null);
  assert.equal(rows[0].mates[0].gainFp, null);
});

test("every teammate is listed as a candidate, not just the top few", () => {
  const D = days(16);
  const on = D.slice(0, 10), off = D.slice(10);
  const star = P("star", on.map((d) => G(d, 50, 34)));
  const mates = Array.from({ length: 9 }, (_, i) => P(`m${i}`, D.map((d) => G(d, 10 + i, 10 + i))));
  const [r] = backupSplits([star, ...mates], { AAA: D });
  assert.equal(r.mates.length, 9);
});

test("a player traded in: only his games for the new team count, from his first game there", () => {
  const D = days(16);
  const early = D.slice(0, 6), late = D.slice(6);
  // played 6 games for BBB, then 8 for AAA, then missed 2 AAA games
  const star = P("star", [...early.map((d) => G(d, 48, 33, "BBB")), ...late.slice(0, 8).map((d) => G(d, 48, 33, "AAA"))]);
  const y = P("y", D.map((d) => G(d, 30, 30)));
  const [r] = backupSplits([star, y], { AAA: D, BBB: D });
  assert.equal(r.x.team, "AAA");
  assert.equal(r.x.missed, 2);   // AAA's games before he arrived don't count as missed
});
