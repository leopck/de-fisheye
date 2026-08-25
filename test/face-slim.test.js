import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_FACE_SLIM_RATIO,
  createFaceSlimModel,
  faceSlimDisplacement,
} from "../src/math/face-slim.js";

const leftIndices = [234, 93, 132, 58, 172, 136, 150, 149, 176, 148];
const rightIndices = [454, 323, 361, 288, 397, 365, 379, 378, 400, 377];

function landmarkFace({ angle = 0, noseOffset = 0 } = {}) {
  const center = { x: 640, y: 350 };
  const axisX = { x: Math.cos(angle), y: Math.sin(angle) };
  const axisY = { x: -Math.sin(angle), y: Math.cos(angle) };
  const place = (x, y) => ({
    x: center.x + axisX.x * x + axisY.x * y,
    y: center.y + axisX.y * x + axisY.y * y,
    z: 0,
  });
  const landmarks = Array.from({ length: 478 }, () => place(0, 0));
  const sideXs = [200, 208, 204, 194, 180, 160, 135, 105, 72, 38];
  const sideYs = [-25, 20, 65, 110, 155, 195, 225, 250, 270, 285];
  leftIndices.forEach((index, position) => {
    landmarks[index] = place(-sideXs[position], sideYs[position]);
  });
  rightIndices.forEach((index, position) => {
    landmarks[index] = place(sideXs[position], sideYs[position]);
  });
  landmarks[1] = place(noseOffset, 45);
  landmarks[10] = place(0, -245);
  landmarks[152] = place(0, 310);
  return {
    x: 410,
    y: 90,
    width: 460,
    height: 590,
    confidence: 1,
    landmarks,
  };
}

test("478-point jaw handles move both contours inward and leave the center fixed", () => {
  const model = createFaceSlimModel(landmarkFace());
  assert.equal(model.landmarkGuided, true);
  assert.equal(model.handles.length, 20);
  assert.ok(Math.abs(model.faceWidth - 400) < 1e-9);

  const left = faceSlimDisplacement(model.handles[5].origin, model, 1);
  const right = faceSlimDisplacement(model.handles[15].origin, model, 1);
  const center = faceSlimDisplacement({ x: 640, y: 350 }, model, 1);
  assert.ok(left.x > model.faceWidth * MAX_FACE_SLIM_RATIO * 0.55);
  assert.ok(right.x < -model.faceWidth * MAX_FACE_SLIM_RATIO * 0.55);
  assert.ok(Math.abs(left.y) < 1e-9);
  assert.ok(Math.abs(right.y) < 1e-9);
  assert.ok(Math.hypot(center.x, center.y) < 1e-9);
});

test("slimming has compact support, a true off state, and linear strength", () => {
  const model = createFaceSlimModel(landmarkFace());
  const point = model.handles[3].origin;
  const full = faceSlimDisplacement(point, model, 1);
  const half = faceSlimDisplacement(point, model, 0.5);
  assert.deepEqual(faceSlimDisplacement(point, model, 0), { x: 0, y: 0, weight: 0 });
  assert.ok(Math.abs(half.x - full.x * 0.5) < 1e-9);
  assert.ok(Math.abs(half.y - full.y * 0.5) < 1e-9);
  assert.deepEqual(
    faceSlimDisplacement({ x: 20, y: 20 }, model, 1),
    { x: 0, y: 0, weight: 0 },
  );
});

test("landmark displacement follows face roll instead of image axes", () => {
  const angle = Math.PI / 6;
  const model = createFaceSlimModel(landmarkFace({ angle }));
  const displacement = faceSlimDisplacement(model.handles[5].origin, model, 1);
  const cross = displacement.x * Math.sin(angle) - displacement.y * Math.cos(angle);
  assert.ok(Math.abs(cross) < 1e-9);
  assert.ok(displacement.x > 0 && displacement.y > 0);
});

test("strong profile views are automatically safety-limited", () => {
  const frontal = createFaceSlimModel(landmarkFace());
  const profile = createFaceSlimModel(landmarkFace({ noseOffset: -145 }));
  assert.ok(profile.poseScale < frontal.poseScale * 0.75);
  assert.ok(profile.poseScale >= 0.35);
});

test("manual face zones receive a conservative landmark-free fallback", () => {
  const model = createFaceSlimModel({ x: 300, y: 150, width: 400, height: 500 });
  assert.equal(model.landmarkGuided, false);
  assert.equal(model.handles.length, 10);
  const left = faceSlimDisplacement(model.handles[4].origin, model, 1);
  const right = faceSlimDisplacement(model.handles[5].origin, model, 1);
  assert.ok(left.x > 0);
  assert.ok(right.x < 0);
});
