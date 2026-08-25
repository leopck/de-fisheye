import test from "node:test";
import assert from "node:assert/strict";
import {
  applySimilarity,
  covarianceAspectRatio,
  fitSimilarity,
  focalLengthFromDiagonalFov,
  perspectiveToStereographic,
} from "../src/math/projection.js";

const frame = { width: 1280, height: 720 };
const calibration = {
  diagonalFovDeg: 96,
  opticalCenterX: 0.5,
  opticalCenterY: 0.5,
  lens: { k1: 0, k2: 0, k3: 0, p1: 0, p2: 0 },
};

function normalize(vector) {
  const length = Math.hypot(...vector);
  return vector.map((value) => value / length);
}

function cross(first, second) {
  return [
    first[1] * second[2] - first[2] * second[1],
    first[2] * second[0] - first[0] * second[2],
    first[0] * second[1] - first[1] * second[0],
  ];
}

function sphericalRing(centerPixel, angularRadius = 0.025, count = 96) {
  const focal = focalLengthFromDiagonalFov(
    frame.width,
    frame.height,
    calibration.diagonalFovDeg,
  );
  const center = normalize([
    (centerPixel.x - frame.width / 2) / focal,
    (centerPixel.y - frame.height / 2) / focal,
    1,
  ]);
  const tangentA = normalize(cross([0, 1, 0], center));
  const tangentB = normalize(cross(center, tangentA));
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    const tangent = tangentA.map(
      (value, axis) => value * Math.cos(angle) + tangentB[axis] * Math.sin(angle),
    );
    const direction = center.map(
      (value, axis) =>
        value * Math.cos(angularRadius) + tangent[axis] * Math.sin(angularRadius),
    );
    return {
      x: frame.width / 2 + (focal * direction[0]) / direction[2],
      y: frame.height / 2 + (focal * direction[1]) / direction[2],
    };
  });
}

test("stereographic map fixes the optical center and the paper boundary radius", () => {
  const center = perspectiveToStereographic(
    { x: frame.width / 2, y: frame.height / 2 },
    frame,
    calibration,
  );
  assert.deepEqual(center, { x: frame.width / 2, y: frame.height / 2 });

  const boundary = { x: frame.width / 2 + frame.height / 2, y: frame.height / 2 };
  const mapped = perspectiveToStereographic(boundary, frame, calibration);
  assert.ok(Math.abs(mapped.x - boundary.x) < 1e-9);
  assert.ok(Math.abs(mapped.y - boundary.y) < 1e-9);
});

test("similarity fit recovers rotation, scale, and translation", () => {
  const source = [{ x: -1, y: -1 }, { x: 2, y: -1 }, { x: 0, y: 3 }];
  const expected = { a: 1.2, b: -0.35, tx: 8, ty: -4 };
  const destination = source.map((point) => applySimilarity(expected, point));
  const fitted = fitSimilarity(source, destination);
  for (const key of ["a", "b", "tx", "ty"]) {
    assert.ok(Math.abs(fitted[key] - expected[key]) < 1e-10);
  }
});

test("stereographic projection restores local circularity near a wide-angle edge", () => {
  const perspectiveRing = sphericalRing({ x: 1120, y: 360 });
  const stereoRing = perspectiveRing.map((point) =>
    perspectiveToStereographic(point, frame, calibration),
  );
  const perspectiveRatio = covarianceAspectRatio(perspectiveRing);
  const stereoRatio = covarianceAspectRatio(stereoRing);
  assert.ok(perspectiveRatio > 1.15, `perspective ratio was ${perspectiveRatio}`);
  assert.ok(stereoRatio < 1.01, `stereographic ratio was ${stereoRatio}`);
});
