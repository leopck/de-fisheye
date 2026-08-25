import { clamp, smoothstep } from "./projection.js";

// MediaPipe's clockwise face-oval contour, starting at the forehead.
export const MEDIAPIPE_FACE_OVAL_INDICES = Object.freeze([
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
]);

// Each contour landmark gets a deliberately small lateral target. The factors
// peak around the lower cheeks and taper toward the temples and chin.
const LANDMARK_HANDLES = Object.freeze([
  { index: 234, side: -1, factor: 0.30 },
  { index: 93, side: -1, factor: 0.44 },
  { index: 132, side: -1, factor: 0.60 },
  { index: 58, side: -1, factor: 0.76 },
  { index: 172, side: -1, factor: 0.90 },
  { index: 136, side: -1, factor: 1.00 },
  { index: 150, side: -1, factor: 1.00 },
  { index: 149, side: -1, factor: 0.94 },
  { index: 176, side: -1, factor: 0.80 },
  { index: 148, side: -1, factor: 0.56 },
  { index: 454, side: 1, factor: 0.30 },
  { index: 323, side: 1, factor: 0.44 },
  { index: 361, side: 1, factor: 0.60 },
  { index: 288, side: 1, factor: 0.76 },
  { index: 397, side: 1, factor: 0.90 },
  { index: 365, side: 1, factor: 1.00 },
  { index: 379, side: 1, factor: 1.00 },
  { index: 378, side: 1, factor: 0.94 },
  { index: 400, side: 1, factor: 0.80 },
  { index: 377, side: 1, factor: 0.56 },
]);

export const MAX_FACE_SLIM_RATIO = 0.06;

function finitePoint(point) {
  return point && Number.isFinite(point.x) && Number.isFinite(point.y)
    ? point
    : null;
}

function normalizedAxis(from, to) {
  const x = to.x - from.x;
  const y = to.y - from.y;
  const length = Math.hypot(x, y);
  return length > 1e-6 ? { x: x / length, y: y / length, length } : null;
}

function landmarkModel(face) {
  const landmarks = face.landmarks;
  if (!Array.isArray(landmarks) || landmarks.length <= 454) return null;

  const left = finitePoint(landmarks[234]);
  const right = finitePoint(landmarks[454]);
  const nose = finitePoint(landmarks[1]);
  if (!left || !right || !nose) return null;

  const axis = normalizedAxis(left, right);
  if (!axis || axis.length < Math.max(8, face.width * 0.25)) return null;

  const project = (point) =>
    (point.x - left.x) * axis.x + (point.y - left.y) * axis.y;
  const nosePosition = project(nose);
  const nearSide = Math.max(0, Math.min(nosePosition, axis.length - nosePosition));
  const farSide = Math.max(1e-6, Math.max(nosePosition, axis.length - nosePosition));
  const yawBalance = clamp(nearSide / farSide, 0, 1);
  // Strong profile views are more prone to contour/background artifacts.
  const poseScale = 0.35 + 0.65 * smoothstep(0.2, 0.58, yawBalance);

  const handles = [];
  for (const specification of LANDMARK_HANDLES) {
    const origin = finitePoint(landmarks[specification.index]);
    if (!origin) continue;
    const magnitude =
      axis.length * MAX_FACE_SLIM_RATIO * specification.factor * poseScale;
    const inward = -specification.side;
    handles.push({
      origin,
      displacement: {
        x: axis.x * magnitude * inward,
        y: axis.y * magnitude * inward,
      },
      radius: axis.length * (0.18 + 0.035 * specification.factor),
    });
  }
  return handles.length >= 8
    ? { handles, landmarkGuided: true, faceWidth: axis.length, poseScale }
    : null;
}

function boxModel(face) {
  if (![face.x, face.y, face.width, face.height].every(Number.isFinite)) return null;
  if (face.width <= 4 || face.height <= 4) return null;

  const samples = [
    { x: 0.07, y: 0.39, factor: 0.34 },
    { x: 0.055, y: 0.53, factor: 0.56 },
    { x: 0.09, y: 0.67, factor: 0.80 },
    { x: 0.16, y: 0.80, factor: 1.00 },
    { x: 0.29, y: 0.91, factor: 0.68 },
  ];
  const handles = [];
  for (const sample of samples) {
    for (const side of [-1, 1]) {
      const xFraction = side < 0 ? sample.x : 1 - sample.x;
      handles.push({
        origin: {
          x: face.x + face.width * xFraction,
          y: face.y + face.height * sample.y,
        },
        displacement: {
          x: -side * face.width * MAX_FACE_SLIM_RATIO * sample.factor,
          y: 0,
        },
        radius: face.width * (0.19 + 0.035 * sample.factor),
      });
    }
  }
  return {
    handles,
    landmarkGuided: false,
    faceWidth: face.width,
    poseScale: 1,
  };
}

export function createFaceSlimModel(face) {
  return landmarkModel(face) ?? boxModel(face);
}

/**
 * Evaluates a compact C1-continuous local-translation field in pixel space.
 * Overlapping handles are averaged, while a lone handle fades exactly to zero
 * at its support boundary.
 */
export function faceSlimDisplacement(point, model, strength = 1) {
  const amount = clamp(strength, 0, 1);
  if (!model || amount <= 0) return { x: 0, y: 0, weight: 0 };

  let x = 0;
  let y = 0;
  let totalWeight = 0;
  for (const handle of model.handles) {
    const radius = Math.max(1e-6, handle.radius);
    const distance = Math.hypot(
      point.x - handle.origin.x,
      point.y - handle.origin.y,
    );
    if (distance >= radius) continue;
    const normalized = distance / radius;
    const weight = (1 - normalized * normalized) ** 2;
    x += handle.displacement.x * weight;
    y += handle.displacement.y * weight;
    totalWeight += weight;
  }

  const divisor = Math.max(1, totalWeight);
  return {
    x: (x / divisor) * amount,
    y: (y / divisor) * amount,
    weight: Math.min(1, totalWeight),
  };
}
