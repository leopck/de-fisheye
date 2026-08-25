import test from "node:test";
import assert from "node:assert/strict";
import { FaceTracker } from "../src/tracking.js";

test("face tracking reduces frame-to-frame detector jitter and holds short dropouts", () => {
  const tracker = new FaceTracker({ timeConstantMs: 120, holdMs: 500 });
  const raw = [];
  const filtered = [];
  for (let index = 0; index < 40; index += 1) {
    const jitter = index % 2 === 0 ? 0.018 : -0.018;
    raw.push(0.4 + jitter);
    const tracks = tracker.update(
      [{ x: 0.4 + jitter, y: 0.3, width: 0.2, height: 0.2, confidence: 0.9 }],
      index * 33,
    );
    filtered.push(tracks[0].x);
  }
  const totalVariation = (values) =>
    values.slice(1).reduce((sum, value, index) => sum + Math.abs(value - values[index]), 0);
  assert.ok(totalVariation(filtered) < totalVariation(raw) * 0.3);
  assert.equal(tracker.update([], 40 * 33 + 200).length, 1);
  assert.equal(tracker.update([], 40 * 33 + 800).length, 0);
});

test("the same temporal filter smooths dense face landmarks", () => {
  const tracker = new FaceTracker({ timeConstantMs: 120, holdMs: 500 });
  const raw = [];
  const filtered = [];
  for (let index = 0; index < 30; index += 1) {
    const jitter = index % 2 === 0 ? 0.02 : -0.02;
    raw.push(0.45 + jitter);
    const tracks = tracker.update(
      [{
        x: 0.3,
        y: 0.2,
        width: 0.4,
        height: 0.5,
        confidence: 1,
        landmarks: [
          { x: 0.45 + jitter, y: 0.4, z: 0.01 + jitter / 10 },
          { x: 0.55 + jitter, y: 0.4, z: -0.01 + jitter / 10 },
        ],
      }],
      index * 33,
    );
    filtered.push(tracks[0].landmarks[0].x);
  }
  const totalVariation = (values) =>
    values.slice(1).reduce((sum, value, index) => sum + Math.abs(value - values[index]), 0);
  assert.ok(totalVariation(filtered) < totalVariation(raw) * 0.3);
  assert.equal(tracker.current()[0].landmarks.length, 2);
});
