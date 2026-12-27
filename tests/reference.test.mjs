import { test } from "node:test";
import assert from "node:assert/strict";
import {
  estimateMap,
  passageEvidence,
  valueAt,
  beatData,
} from "../reference.js";
import { perform, neutral } from "../performance.js";
const report = {
  duration: 12,
  profile: "solo",
  levelHz: 10,
  level: Array(120).fill(-23),
  notes: [
    [0, 1, 48, 63],
    [9.99, 10.1, 60, 67],
    [10, 10.4, 55, 50],
    [10.022, 10.4, 72, 68],
    [10.023, 10.5, 64, 80],
    [10.2, 11, 77, 42],
    [10.24, 11, 50, 44],
    [11, 12, 40, 49],
  ],
  pedal: [
    [0.7, 100],
    [10.1, 60],
    [10.2, 39],
    [10.4, 1],
    [10.5, 110],
    [11, 0],
  ],
};
test("a study has a bounded window and steps into the previous pedal value", () => {
  const p = passageEvidence(report, 10, 11);
  assert.equal(valueAt(report.pedal, 0), null);
  assert.equal(valueAt(report.pedal, 10.1), 60);
  assert.equal(p.notes.length, 5);
  assert.deepEqual(p.releases, [10.2]);
  assert.deepEqual(p.pedal[0], [10, 100]);
  assert.equal(p.levels.length, 10);
  assert.equal(p.pairs.length, 2);
  assert.equal(p.pairs[0].balance, 18);
  assert.equal(p.pairs[0].delay, 22);
  assert.equal(p.balance, 8);
  assert.equal(p.delay, -9);
});
test("no inferred piano properties in a mixed recording by default", () => {
  const mix = { ...report, profile: "ensemble" };
  assert.deepEqual(Object.keys(passageEvidence(mix, 0, 3, false)), [
    "levels",
    "peak",
  ]);
  assert.throws(() => estimateMap(mix), /isolated/);
});
test("a passage can be shaped and compared without changing the source clock", () => {
  const before = structuredClone(report);
  const map = estimateMap(report);
  assert.equal(map.pages, 2);
  assert.equal(map.notes[2].page, 2);
  const edit = { ...neutral(), level: 6, start: 10, stop: 11 };
  const trial = perform(map, 1, 1, [edit], [10, 11]);
  assert.equal(trial.notes.length, 5);
  assert.equal(trial.notes[0][0], 0);
  assert.equal(trial.notes[0][3], 56);
  assert.equal(trial.pedal[0][1], 100);
  assert.deepEqual(report, before);
});
test("checked pulse is in source time with no extrapolation", () => {
  const beats = {
    firstBar: 7,
    metre: 3,
    times: [10.2, 11.5, 12.8, 13.7, 14.5],
  };
  assert.deepEqual(beatData(beats, 13.4, 20), [
    { bar: 8, beat: 1, seconds: 0.8, t: 13.7, next: 14.5 },
  ]);
  assert.deepEqual(beatData(beats, 0, 3), []);
  assert.deepEqual(beatData(undefined, 1, 5), []);
});
