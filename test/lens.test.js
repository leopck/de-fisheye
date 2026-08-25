import test from "node:test";
import assert from "node:assert/strict";
import {
  distortNormalized,
  undistortNormalized,
  validateCalibration,
} from "../src/math/lens.js";

const frame = { width: 1920, height: 1080 };
const base = {
  diagonalFovDeg: 96,
  opticalCenterX: 0.5,
  opticalCenterY: 0.5,
};

test("Brown-Conrady undistortion inverts radial and tangential distortion", () => {
  const coefficients = { k1: -0.13, k2: 0.035, k3: -0.004, p1: 0.001, p2: -0.0015 };
  for (let row = -4; row <= 4; row += 1) {
    for (let column = -6; column <= 6; column += 1) {
      const point = { x: column / 10, y: row / 10 };
      const distorted = distortNormalized(point, coefficients);
      const recovered = undistortNormalized(distorted, coefficients);
      assert.ok(Math.hypot(recovered.x - point.x, recovered.y - point.y) < 1e-8);
    }
  }
});

test("calibration validation accepts a realistic profile", () => {
  const result = validateCalibration(frame, {
    ...base,
    lens: { k1: -0.08, k2: 0.02, k3: 0, p1: 0.0005, p2: -0.0004 },
  });
  assert.equal(result.valid, true, result.reason);
  assert.ok(result.minimumDeterminant > 0.05);
});

test("calibration validation rejects a folding non-bijective profile", () => {
  const result = validateCalibration(frame, {
    ...base,
    lens: { k1: -2, k2: 0, k3: 0, p1: 0, p2: 0 },
  });
  assert.equal(result.valid, false);
  assert.match(result.reason, /folds|non-bijective/);
});
