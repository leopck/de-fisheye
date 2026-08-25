import { clamp, focalLengthFromDiagonalFov } from "./projection.js";

const DEFAULT_COEFFICIENTS = Object.freeze({
  k1: 0,
  k2: 0,
  k3: 0,
  p1: 0,
  p2: 0,
});

export function calibrationCoefficients(calibration) {
  return {
    ...DEFAULT_COEFFICIENTS,
    ...(calibration.lens ?? {}),
  };
}

export function cameraIntrinsics(frame, calibration) {
  const focalLength = focalLengthFromDiagonalFov(
    frame.width,
    frame.height,
    calibration.diagonalFovDeg,
  );
  return {
    fx: calibration.fx ?? focalLength,
    fy: calibration.fy ?? focalLength,
    cx: calibration.opticalCenterX * frame.width,
    cy: calibration.opticalCenterY * frame.height,
  };
}

export function distortNormalized(point, coefficients = DEFAULT_COEFFICIENTS) {
  const { k1, k2, k3, p1, p2 } = {
    ...DEFAULT_COEFFICIENTS,
    ...coefficients,
  };
  const { x, y } = point;
  const radius2 = x * x + y * y;
  const radius4 = radius2 * radius2;
  const radius6 = radius4 * radius2;
  const radial = 1 + k1 * radius2 + k2 * radius4 + k3 * radius6;
  return {
    x: x * radial + 2 * p1 * x * y + p2 * (radius2 + 2 * x * x),
    y: y * radial + p1 * (radius2 + 2 * y * y) + 2 * p2 * x * y,
  };
}

export function distortionJacobian(point, coefficients = DEFAULT_COEFFICIENTS) {
  const { k1, k2, k3, p1, p2 } = {
    ...DEFAULT_COEFFICIENTS,
    ...coefficients,
  };
  const { x, y } = point;
  const radius2 = x * x + y * y;
  const radius4 = radius2 * radius2;
  const radial = 1 + k1 * radius2 + k2 * radius4 + k3 * radius4 * radius2;
  const radialSlope = k1 + 2 * k2 * radius2 + 3 * k3 * radius4;
  const radialX = 2 * x * radialSlope;
  const radialY = 2 * y * radialSlope;

  return {
    xx: radial + x * radialX + 2 * p1 * y + 6 * p2 * x,
    xy: x * radialY + 2 * p1 * x + 2 * p2 * y,
    yx: y * radialX + 2 * p1 * x + 2 * p2 * y,
    yy: radial + y * radialY + 6 * p1 * y + 2 * p2 * x,
  };
}

export function undistortNormalized(
  distortedPoint,
  coefficients = DEFAULT_COEFFICIENTS,
  iterations = 10,
) {
  let estimate = { ...distortedPoint };
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const projected = distortNormalized(estimate, coefficients);
    const errorX = projected.x - distortedPoint.x;
    const errorY = projected.y - distortedPoint.y;
    if (Math.hypot(errorX, errorY) < 1e-11) break;

    const jacobian = distortionJacobian(estimate, coefficients);
    const determinant = jacobian.xx * jacobian.yy - jacobian.xy * jacobian.yx;
    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-10) {
      throw new Error("Lens profile is not locally invertible.");
    }
    estimate = {
      x:
        estimate.x -
        (jacobian.yy * errorX - jacobian.xy * errorY) / determinant,
      y:
        estimate.y -
        (-jacobian.yx * errorX + jacobian.xx * errorY) / determinant,
    };
  }
  return estimate;
}

export function undistortPixel(point, frame, calibration) {
  const intrinsics = cameraIntrinsics(frame, calibration);
  const normalized = {
    x: (point.x - intrinsics.cx) / intrinsics.fx,
    y: (point.y - intrinsics.cy) / intrinsics.fy,
  };
  const undistorted = undistortNormalized(
    normalized,
    calibrationCoefficients(calibration),
  );
  return {
    x: undistorted.x * intrinsics.fx + intrinsics.cx,
    y: undistorted.y * intrinsics.fy + intrinsics.cy,
  };
}

function perimeterSamples(frame, samplesPerEdge = 24) {
  const points = [];
  for (let index = 0; index <= samplesPerEdge; index += 1) {
    const t = index / samplesPerEdge;
    points.push({ x: t * frame.width, y: 0 });
    points.push({ x: t * frame.width, y: frame.height });
    points.push({ x: 0, y: t * frame.height });
    points.push({ x: frame.width, y: t * frame.height });
  }
  return points;
}

export function createLensMap(frame, calibration, fitMode = "contain") {
  const mappedBoundary = perimeterSamples(frame).map((point) =>
    undistortPixel(point, frame, calibration),
  );
  const bounds = mappedBoundary.reduce(
    (result, point) => ({
      minX: Math.min(result.minX, point.x),
      maxX: Math.max(result.maxX, point.x),
      minY: Math.min(result.minY, point.y),
      maxY: Math.max(result.maxY, point.y),
    }),
    { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity },
  );
  const widthScale = frame.width / Math.max(1e-9, bounds.maxX - bounds.minX);
  const heightScale = frame.height / Math.max(1e-9, bounds.maxY - bounds.minY);
  const scale = fitMode === "cover"
    ? Math.max(widthScale, heightScale)
    : Math.min(widthScale, heightScale);
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;

  return {
    scale,
    bounds,
    map(point) {
      const undistorted = undistortPixel(point, frame, calibration);
      return {
        x: (undistorted.x - centerX) * scale + frame.width / 2,
        y: (undistorted.y - centerY) * scale + frame.height / 2,
      };
    },
  };
}

export function validateCalibration(frame, calibration) {
  const numericValues = [
    calibration.diagonalFovDeg,
    calibration.opticalCenterX,
    calibration.opticalCenterY,
    ...Object.values(calibrationCoefficients(calibration)),
  ];
  if (!numericValues.every(Number.isFinite)) {
    return { valid: false, reason: "Calibration values must be finite numbers." };
  }
  if (calibration.diagonalFovDeg < 40 || calibration.diagonalFovDeg > 150) {
    return { valid: false, reason: "Diagonal FOV must be between 40° and 150°." };
  }
  if (
    calibration.opticalCenterX < 0.35 ||
    calibration.opticalCenterX > 0.65 ||
    calibration.opticalCenterY < 0.35 ||
    calibration.opticalCenterY > 0.65
  ) {
    return { valid: false, reason: "Optical center must remain inside the central 30%." };
  }

  const coefficients = calibrationCoefficients(calibration);
  const intrinsics = cameraIntrinsics(frame, calibration);
  let minimumDeterminant = Infinity;
  for (let row = 0; row <= 16; row += 1) {
    for (let column = 0; column <= 16; column += 1) {
      const point = {
        x: (column / 16) * frame.width,
        y: (row / 16) * frame.height,
      };
      const normalized = {
        x: (point.x - intrinsics.cx) / intrinsics.fx,
        y: (point.y - intrinsics.cy) / intrinsics.fy,
      };
      const jacobian = distortionJacobian(normalized, coefficients);
      const determinant = jacobian.xx * jacobian.yy - jacobian.xy * jacobian.yx;
      minimumDeterminant = Math.min(minimumDeterminant, determinant);
    }
  }
  if (!Number.isFinite(minimumDeterminant) || minimumDeterminant <= 0.05) {
    return {
      valid: false,
      reason: "Lens mapping folds or becomes non-bijective inside this frame.",
      minimumDeterminant,
    };
  }

  return {
    valid: true,
    minimumDeterminant: clamp(minimumDeterminant, -1e6, 1e6),
  };
}
