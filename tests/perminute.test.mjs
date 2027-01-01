import test from "node:test";
import assert from "node:assert/strict";
import { perMinuteShape, PM } from "../js/model.js";

const rates = [0.8, 0.9, 1, 1, 1.1, 1.2, 0.95, 1.05];
const mins = [0.9, 1, 1.1, 1, 0.95, 1.05, 1, 1];
const top = (s) => s[Math.floor(0.9 * s.length)];

test("per-minute range: 41 equally likely ratios with mean 1", () => {
  for (const t of [0, 1, 2]) {
    const s = perMinuteShape(rates, mins, t);
    assert.equal(s.length, 41);
    assert.ok(Math.abs(s.reduce((a, x) => a + x, 0) / s.length - 1) < 1e-9);
    assert.ok(s.every((x) => x >= 0));
  }
});

test("low-projected players get more upside than stars (minutes swing more)", () => {
  assert.ok(top(perMinuteShape(rates, mins, 0)) > top(perMinuteShape(rates, mins, 2)));
  assert.equal(PM.minRatios.length, 3);
});

import { widenUpside, INJ } from "../js/model.js";
test("stacked-absence boost widens only the upside and keeps the mean at 1", () => {
  const s = [0.5, 0.8, 1, 1.2, 1.5];
  const w = widenUpside(s, INJ.up);
  assert.ok(Math.abs(w.reduce((a, x) => a + x, 0) / w.length - 1) < 1e-9);
  assert.ok(w[4] / w[2] > s[4] / s[2]);
});
