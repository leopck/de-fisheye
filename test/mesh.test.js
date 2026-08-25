import test from "node:test";
import assert from "node:assert/strict";
import { covarianceAspectRatio, focalLengthFromDiagonalFov } from "../src/math/projection.js";
import { buildCorrectionMesh, warpPoint } from "../src/math/mesh.js";

const frame = { width: 1280, height: 720 };
const calibration = {
  diagonalFovDeg: 104,
  opticalCenterX: 0.5,
  opticalCenterY: 0.5,
  lens: { k1: 0, k2: 0, k3: 0, p1: 0, p2: 0 },
};

function sphericalRing(centerPixel, angularRadius = 0.04, count = 96) {
  const focal = focalLengthFromDiagonalFov(frame.width, frame.height, calibration.diagonalFovDeg);
  const vector = [
    (centerPixel.x - frame.width / 2) / focal,
    (centerPixel.y - frame.height / 2) / focal,
    1,
  ];
  const length = Math.hypot(...vector);
  const center = vector.map((value) => value / length);
  const tangentA = [center[2], 0, -center[0]];
  const tangentLength = Math.hypot(...tangentA);
  for (let axis = 0; axis < 3; axis += 1) tangentA[axis] /= tangentLength;
  const tangentB = [
    center[1] * tangentA[2] - center[2] * tangentA[1],
    center[2] * tangentA[0] - center[0] * tangentA[2],
    center[0] * tangentA[1] - center[1] * tangentA[0],
  ];
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    const direction = center.map(
      (value, axis) =>
        value * Math.cos(angularRadius) +
        (tangentA[axis] * Math.cos(angle) + tangentB[axis] * Math.sin(angle)) *
          Math.sin(angularRadius),
    );
    return {
      x: frame.width / 2 + (focal * direction[0]) / direction[2],
      y: frame.height / 2 + (focal * direction[1]) / direction[2],
    };
  });
}

test("zero lens coefficients and no faces produce an identity mesh", () => {
  const mesh = buildCorrectionMesh({ frame, calibration, faces: [] });
  mesh.vertices.forEach((point, index) => {
    assert.ok(Math.abs(point.x - mesh.textureCoordinates[index].x) < 1e-10);
    assert.ok(Math.abs(point.y - mesh.textureCoordinates[index].y) < 1e-10);
  });
  assert.equal(mesh.diagnostics.safetyScale, 1);
});

test("an edge face receives materially more correction than a centered face", () => {
  const centered = buildCorrectionMesh({
    frame,
    calibration,
    faces: [{ x: 540, y: 260, width: 200, height: 200, confidence: 1 }],
  });
  const edge = buildCorrectionMesh({
    frame,
    calibration,
    faces: [{ x: 1010, y: 260, width: 200, height: 200, confidence: 1 }],
  });
  const maxMagnitude = (mesh) =>
    Math.max(...mesh.displacement.x.map((x, index) => Math.hypot(x, mesh.displacement.y[index])));
  assert.ok(maxMagnitude(edge) > maxMagnitude(centered) * 2.5);
});

test("the local mesh improves spherical face congruence near the edge", () => {
  const ring = sphericalRing({ x: 1080, y: 360 });
  const xs = ring.map((point) => point.x);
  const ys = ring.map((point) => point.y);
  const face = {
    x: Math.min(...xs) - 12,
    y: Math.min(...ys) - 12,
    width: Math.max(...xs) - Math.min(...xs) + 24,
    height: Math.max(...ys) - Math.min(...ys) + 24,
    confidence: 1,
  };
  const mesh = buildCorrectionMesh({ frame, calibration, faces: [face] });
  const before = covarianceAspectRatio(ring);
  const after = covarianceAspectRatio(ring.map((point) => warpPoint(mesh, point)));
  const remainingAnisotropy = (after - 1) / (before - 1);
  assert.ok(after < 1.05, `aspect ratio ${before} -> ${after}`);
  assert.ok(
    remainingAnisotropy < 0.2,
    `remaining anisotropy was ${remainingAnisotropy * 100}%`,
  );
  assert.ok(mesh.diagnostics.minimumAreaRatio >= 0.12);
});

test("randomized groups remain finite and fold-free through the supported FOV range", () => {
  let seed = 0x5eed1234;
  const random = () => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  for (let trial = 0; trial < 60; trial += 1) {
    const faces = Array.from({ length: 1 + Math.floor(random() * 7) }, () => {
      const size = 90 + random() * 180;
      return {
        x: random() * (frame.width - size),
        y: random() * (frame.height - size),
        width: size,
        height: size * (0.85 + random() * 0.3),
        confidence: 0.6 + random() * 0.4,
      };
    });
    const mesh = buildCorrectionMesh({
      frame,
      calibration: { ...calibration, diagonalFovDeg: 70 + random() * 50 },
      faces,
      options: { faceStrength: random() * 1.25 },
    });
    assert.ok(mesh.vertices.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)));
    assert.ok(mesh.diagnostics.minimumAreaRatio >= 0.119999);
  }
});
