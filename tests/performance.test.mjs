import { test } from "node:test";
import assert from "node:assert/strict";
import { neutral, perform, curveAt } from "../performance.js";
const map = {
  bars: [{ t: 0 }, { t: 1 }],
  notes: [
    { t: 0, end: 0.45, key: 60, v: 60, staff: 2 },
    { t: 0, end: 0.85, key: 75, v: 80, staff: 1 },
    { t: 1, end: 1.6, key: 73, v: 72, staff: 1 },
  ],
  duration: 2,
  pedal: [
    [0.4, 90],
    [1.8, 0],
  ],
};
const edit = (patch) => ({ ...neutral(), start: 0, stop: 1, ...patch });
test("an edit never changes the source, out-of-scope notes or another reading", () => {
  const saved = structuredClone(map);
  const a = perform(map, 0, 1, [
    edit({ ids: [1], level: 16, length: 60, delay: 50 }),
  ]);
  assert.equal(a.notes[0][3], 60);
  assert.equal(a.notes[1][3], 96);
  assert.equal(a.notes[1][0], 0.05);
  assert.ok(Math.abs(a.notes[1][1] - 0.56) < 0.001);
  assert.equal(a.notes[2][3], 72);
  assert.deepEqual(map, saved);
  assert.deepEqual(
    perform(map, 0, 1, [], [0.85, 1.7]).notes.map((n) => n[2]),
    [73],
  );
  assert.equal(perform(map, 0, 1).notes[1][3], 80);
});
test("rubato moves both voices and pedal on a shared local clock", () => {
  const r = perform(map, 0, 1, [edit({ tempo: 50 })]);
  assert.ok(Math.abs(r.duration - 3) < 0.001);
  assert.ok(Math.abs(r.notes[2][0] - 2) < 0.001);
  assert.ok(Math.abs(r.pedal[0][0] - 0.8) < 0.001);
  assert.equal(curveAt([20, -20, 0], 0.25), 0);
  assert.ok(
    perform(map, 0, 1, [edit({ curve: [-10, -20, -30, 0, 0] })]).duration > 2,
  );
});
test("partial pedals, hand weighting, chord voicing and passage boundaries", () => {
  const r = perform(map, 0, 1, [
    edit({ staff: 1, voice: 14, spread: 80, pedal: 50, catch: 20 }),
  ]);
  assert.equal(r.notes[1][3], 94);
  assert.equal(r.notes[1][0], 0.08);
  assert.equal(r.notes[0][3], 60);
  assert.equal(r.pedal[0][1], 64);
  const cut = perform(map, 1, 1);
  assert.equal(cut.notes.length, 1);
  assert.deepEqual(cut.pedal[0], [0, 90]);
  assert.equal(cut.notes[0][0], 0);
  assert.equal(cut.pedal.at(-1)[1], 0);
});
