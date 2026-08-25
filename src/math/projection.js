const EPSILON = 1e-12;

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function smoothstep(edge0, edge1, value) {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function focalLengthFromDiagonalFov(width, height, diagonalFovDeg) {
  const fov = clamp(diagonalFovDeg, 1, 179) * (Math.PI / 180);
  return Math.hypot(width, height) / (2 * Math.tan(fov / 2));
}

export function stereographicScale(width, height, focalLength) {
  const diameter = Math.min(width, height);
  const boundaryRadius = diameter / 2;
  const denominator = Math.tan(
    0.5 * Math.atan(boundaryRadius / focalLength),
  );
  return denominator > EPSILON ? boundaryRadius / denominator : 2 * focalLength;
}

/**
 * Maps a rectilinear (perspective) image point to the stereographic target
 * used by Shih, Lai, and Liang (SIGGRAPH 2019), equations 1 and 2.
 */
export function perspectiveToStereographic(point, frame, calibration) {
  const centerX = calibration.opticalCenterX * frame.width;
  const centerY = calibration.opticalCenterY * frame.height;
  const dx = point.x - centerX;
  const dy = point.y - centerY;
  const radius = Math.hypot(dx, dy);
  if (radius < EPSILON) return { x: centerX, y: centerY };

  const focalLength = focalLengthFromDiagonalFov(
    frame.width,
    frame.height,
    calibration.diagonalFovDeg,
  );
  const scale = stereographicScale(frame.width, frame.height, focalLength);
  const stereoRadius =
    scale * Math.tan(0.5 * Math.atan(radius / focalLength));
  const ratio = stereoRadius / radius;
  return {
    x: centerX + dx * ratio,
    y: centerY + dy * ratio,
  };
}

/** Fits destination ~= [a -b; b a] * source + translation. */
export function fitSimilarity(source, destination) {
  if (source.length !== destination.length || source.length < 2) {
    throw new Error("Similarity fitting needs matching point sets.");
  }

  const sourceMean = source.reduce(
    (mean, point) => ({ x: mean.x + point.x, y: mean.y + point.y }),
    { x: 0, y: 0 },
  );
  const destinationMean = destination.reduce(
    (mean, point) => ({ x: mean.x + point.x, y: mean.y + point.y }),
    { x: 0, y: 0 },
  );
  sourceMean.x /= source.length;
  sourceMean.y /= source.length;
  destinationMean.x /= destination.length;
  destinationMean.y /= destination.length;

  let dot = 0;
  let cross = 0;
  let denominator = 0;
  for (let index = 0; index < source.length; index += 1) {
    const sx = source[index].x - sourceMean.x;
    const sy = source[index].y - sourceMean.y;
    const dx = destination[index].x - destinationMean.x;
    const dy = destination[index].y - destinationMean.y;
    dot += sx * dx + sy * dy;
    cross += sx * dy - sy * dx;
    denominator += sx * sx + sy * sy;
  }

  const a = denominator > EPSILON ? dot / denominator : 1;
  const b = denominator > EPSILON ? cross / denominator : 0;
  return {
    a,
    b,
    tx: destinationMean.x - a * sourceMean.x + b * sourceMean.y,
    ty: destinationMean.y - b * sourceMean.x - a * sourceMean.y,
  };
}

export function applySimilarity(transform, point) {
  return {
    x: transform.a * point.x - transform.b * point.y + transform.tx,
    y: transform.b * point.x + transform.a * point.y + transform.ty,
  };
}

export function covarianceAspectRatio(points) {
  if (points.length < 3) return 1;
  const mean = points.reduce(
    (sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }),
    { x: 0, y: 0 },
  );
  mean.x /= points.length;
  mean.y /= points.length;

  let xx = 0;
  let xy = 0;
  let yy = 0;
  for (const point of points) {
    const x = point.x - mean.x;
    const y = point.y - mean.y;
    xx += x * x;
    xy += x * y;
    yy += y * y;
  }
  const trace = xx + yy;
  const discriminant = Math.sqrt(Math.max(0, (xx - yy) ** 2 + 4 * xy ** 2));
  const major = Math.max(EPSILON, (trace + discriminant) / 2);
  const minor = Math.max(EPSILON, (trace - discriminant) / 2);
  return Math.sqrt(major / minor);
}
