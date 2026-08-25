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

function landmarkFace() {
  const landmarks = Array.from({ length: 478 }, () => ({ x: 640, y: 360, z: 0 }));
  const leftIndices = [234, 93, 132, 58, 172, 136, 150, 149, 176, 148];
  const rightIndices = [454, 323, 361, 288, 397, 365, 379, 378, 400, 377];
  const xs = [440, 432, 438, 450, 465, 480, 505, 530, 565, 600];
  const ys = [300, 335, 370, 405, 445, 480, 510, 532, 548, 558];
  leftIndices.forEach((index, position) => {
    landmarks[index] = { x: xs[position], y: ys[position], z: 0 };
  });
  rightIndices.forEach((index, position) => {
    landmarks[index] = { x: frame.width - xs[position], y: ys[position], z: 0 };
  });
  landmarks[1] = { x: 640, y: 345, z: 0 };
  return { x: 410, y: 110, width: 460, height: 500, confidence: 1, landmarks };
}

test("zero lens coefficients and no faces produce an identity mesh", () => {
  const mesh = buildCorrectionMesh({ frame, calibration, faces: [] });
  mesh.vertices.forEach((point, index) => {
    assert.ok(Math.abs(point.x - mesh.textureCoordinates[index].x) < 1e-10);
    assert.ok(Math.abs(point.y - mesh.textureCoordinates[index].y) < 1e-10);
  });
  assert.equal(mesh.diagnostics.safetyScale, 1);
});

test("face slimming is independently off and narrows landmark-guided jaw points", () => {
  const face = landmarkFace();
  const off = buildCorrectionMesh({
    frame,
    calibration,
    faces: [face],
    options: { faceStrength: 0, faceSlimStrength: 0 },
  });
  off.vertices.forEach((point, index) => {
    assert.ok(Math.abs(point.x - off.textureCoordinates[index].x) < 1e-10);
    assert.ok(Math.abs(point.y - off.textureCoordinates[index].y) < 1e-10);
  });

  const slim = buildCorrectionMesh({
    frame,
    calibration,
    faces: [face],
    options: { faceStrength: 0, faceSlimStrength: 1 },
  });
  const leftSource = face.landmarks[136];
  const rightSource = face.landmarks[365];
  const leftTarget = warpPoint(slim, leftSource);
  const rightTarget = warpPoint(slim, rightSource);
  const centerTarget = warpPoint(slim, { x: 640, y: 360 });
  assert.ok(leftTarget.x > leftSource.x + 4, `${leftSource.x} -> ${leftTarget.x}`);
  assert.ok(rightTarget.x < rightSource.x - 4, `${rightSource.x} -> ${rightTarget.x}`);
  assert.ok(Math.abs(centerTarget.x - 640) < 0.5);
  assert.equal(slim.diagnostics.landmarkGuidedFaceCount, 1);
  assert.equal(slim.diagnostics.slimmingHandleCount, 20);
  assert.ok(slim.diagnostics.minimumAreaRatio >= 0.12);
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
      options: {
        faceStrength: random() * 1.25,
        faceSlimStrength: random(),
      },
    });
    assert.ok(mesh.vertices.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)));
    assert.ok(mesh.diagnostics.minimumAreaRatio >= 0.119999);
  }
});
