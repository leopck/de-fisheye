import {
  applySimilarity,
  clamp,
  fitSimilarity,
  perspectiveToStereographic,
  smoothstep,
} from "./projection.js";
import { createLensMap, validateCalibration } from "./lens.js";
import { createFaceSlimModel, faceSlimDisplacement } from "./face-slim.js";

const DEFAULT_OPTIONS = Object.freeze({
  rows: 25,
  faceStrength: 1,
  faceSlimStrength: 0,
  faceAnchor: 24,
  identityAnchor: 7,
  residualAnchor: 0.15,
  boundaryAnchor: 60,
  smoothness: 1.8,
  bending: 0.32,
  temporal: 2.5,
  maxIterations: 90,
  tolerance: 1e-7,
  fitMode: "contain",
});

function normalizeFace(face, frame) {
  const width = clamp(face.width, 4, frame.width * 1.5);
  const height = clamp(face.height, 4, frame.height * 1.5);
  return {
    ...face,
    x: clamp(face.x, -width, frame.width),
    y: clamp(face.y, -height, frame.height),
    width,
    height,
    confidence: clamp(face.confidence ?? 1, 0, 1),
  };
}

function ellipseMetric(point, face) {
  const centerX = face.x + face.width / 2;
  const centerY = face.y + face.height / 2;
  const radiusX = Math.max(2, face.width * 0.58);
  const radiusY = Math.max(2, face.height * 0.66);
  return Math.hypot(
    (point.x - centerX) / radiusX,
    (point.y - centerY) / radiusY,
  );
}

function createFaceModel(face, frame, calibration, lensMap) {
  const perspectivePoints = [];
  const stereographicPoints = [];
  const centerX = face.x + face.width / 2;
  const centerY = face.y + face.height / 2;
  const radiusX = face.width * 0.5;
  const radiusY = face.height * 0.58;

  for (let index = 0; index < 24; index += 1) {
    const angle = (index / 24) * Math.PI * 2;
    const sourcePoint = {
      x: centerX + Math.cos(angle) * radiusX,
      y: centerY + Math.sin(angle) * radiusY,
    };
    const rectified = lensMap.map(sourcePoint);
    perspectivePoints.push(rectified);
    stereographicPoints.push(
      perspectiveToStereographic(rectified, frame, calibration),
    );
  }

  const similarity = fitSimilarity(stereographicPoints, perspectivePoints);
  return {
    face,
    slimModel: createFaceSlimModel(face),
    target(rectifiedPoint) {
      return applySimilarity(
        similarity,
        perspectiveToStereographic(rectifiedPoint, frame, calibration),
      );
    },
  };
}

function createGrid(frame, rows) {
  const columns = Math.max(3, Math.round(((rows - 1) * frame.width) / frame.height) + 1);
  const source = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      source.push({
        x: (column / (columns - 1)) * frame.width,
        y: (row / (rows - 1)) * frame.height,
      });
    }
  }
  return { rows, columns, source };
}

function addFirstDifference(output, values, first, second, weight) {
  const difference = values[first] - values[second];
  output[first] += weight * difference;
  output[second] -= weight * difference;
}

function addSecondDifference(output, values, first, middle, last, weight) {
  const difference = values[first] - 2 * values[middle] + values[last];
  output[first] += weight * difference;
  output[middle] -= 2 * weight * difference;
  output[last] += weight * difference;
}

function buildOperator(grid, dataWeights, options) {
  const { rows, columns } = grid;
  const diagonal = Float64Array.from(dataWeights);

  const addDiagonalFirst = (first, second, weight) => {
    diagonal[first] += weight;
    diagonal[second] += weight;
  };
  const addDiagonalSecond = (first, middle, last, weight) => {
    diagonal[first] += weight;
    diagonal[middle] += 4 * weight;
    diagonal[last] += weight;
  };

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const index = row * columns + column;
      if (column + 1 < columns) addDiagonalFirst(index, index + 1, options.smoothness);
      if (row + 1 < rows) addDiagonalFirst(index, index + columns, options.smoothness);
      if (column + 2 < columns) {
        addDiagonalSecond(index, index + 1, index + 2, options.bending);
      }
      if (row + 2 < rows) {
        addDiagonalSecond(index, index + columns, index + 2 * columns, options.bending);
      }
    }
  }

  return {
    diagonal,
    multiply(values) {
      const output = new Float64Array(values.length);
      for (let index = 0; index < values.length; index += 1) {
        output[index] = dataWeights[index] * values[index];
      }
      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const index = row * columns + column;
          if (column + 1 < columns) {
            addFirstDifference(output, values, index, index + 1, options.smoothness);
          }
          if (row + 1 < rows) {
            addFirstDifference(output, values, index, index + columns, options.smoothness);
          }
          if (column + 2 < columns) {
            addSecondDifference(
              output,
              values,
              index,
              index + 1,
              index + 2,
              options.bending,
            );
          }
          if (row + 2 < rows) {
            addSecondDifference(
              output,
              values,
              index,
              index + columns,
              index + 2 * columns,
              options.bending,
            );
          }
        }
      }
      return output;
    },
  };
}

function dot(first, second) {
  let result = 0;
  for (let index = 0; index < first.length; index += 1) {
    result += first[index] * second[index];
  }
  return result;
}

function solvePcg(operator, rightHandSide, initial, options) {
  const result = Float64Array.from(initial ?? new Float64Array(rightHandSide.length));
  let residual = operator.multiply(result);
  for (let index = 0; index < residual.length; index += 1) {
    residual[index] = rightHandSide[index] - residual[index];
  }
  let preconditioned = Float64Array.from(residual, (value, index) =>
    value / Math.max(1e-12, operator.diagonal[index]),
  );
  let direction = Float64Array.from(preconditioned);
  let residualDot = dot(residual, preconditioned);
  const initialNorm = Math.sqrt(Math.max(1e-30, dot(residual, residual)));
  let iterations = 0;

  for (; iterations < options.maxIterations; iterations += 1) {
    const product = operator.multiply(direction);
    const denominator = dot(direction, product);
    if (Math.abs(denominator) < 1e-24) break;
    const alpha = residualDot / denominator;
    for (let index = 0; index < result.length; index += 1) {
      result[index] += alpha * direction[index];
      residual[index] -= alpha * product[index];
    }
    if (Math.sqrt(dot(residual, residual)) <= options.tolerance * initialNorm) {
      iterations += 1;
      break;
    }
    preconditioned = Float64Array.from(residual, (value, index) =>
      value / Math.max(1e-12, operator.diagonal[index]),
    );
    const nextResidualDot = dot(residual, preconditioned);
    const beta = nextResidualDot / Math.max(1e-30, residualDot);
    for (let index = 0; index < direction.length; index += 1) {
      direction[index] = preconditioned[index] + beta * direction[index];
    }
    residualDot = nextResidualDot;
  }
  return { values: result, iterations };
}

function signedArea(first, second, third) {
  return (
    (second.x - first.x) * (third.y - first.y) -
    (second.y - first.y) * (third.x - first.x)
  );
}

function minimumAreaRatio(base, vertices, grid) {
  let minimum = Infinity;
  for (let row = 0; row + 1 < grid.rows; row += 1) {
    for (let column = 0; column + 1 < grid.columns; column += 1) {
      const topLeft = row * grid.columns + column;
      const topRight = topLeft + 1;
      const bottomLeft = topLeft + grid.columns;
      const bottomRight = bottomLeft + 1;
      const baseFirst = signedArea(base[topLeft], base[topRight], base[bottomLeft]);
      const baseSecond = signedArea(base[topRight], base[bottomRight], base[bottomLeft]);
      const first = signedArea(vertices[topLeft], vertices[topRight], vertices[bottomLeft]);
      const second = signedArea(vertices[topRight], vertices[bottomRight], vertices[bottomLeft]);
      minimum = Math.min(
        minimum,
        first / Math.max(1e-12, baseFirst),
        second / Math.max(1e-12, baseSecond),
      );
    }
  }
  return minimum;
}

function safeVertices(base, displacementX, displacementY, grid) {
  const verticesAtScale = (scale) =>
    base.map((point, index) => ({
      x: point.x + displacementX[index] * scale,
      y: point.y + displacementY[index] * scale,
    }));
  let safetyScale = 1;
  let vertices = verticesAtScale(safetyScale);
  while (minimumAreaRatio(base, vertices, grid) < 0.12 && safetyScale > 0.02) {
    safetyScale *= 0.75;
    vertices = verticesAtScale(safetyScale);
  }
  return {
    vertices,
    safetyScale,
    minimumAreaRatio: minimumAreaRatio(base, vertices, grid),
  };
}

function createIndices(grid) {
  const indices = [];
  for (let row = 0; row + 1 < grid.rows; row += 1) {
    for (let column = 0; column + 1 < grid.columns; column += 1) {
      const topLeft = row * grid.columns + column;
      const topRight = topLeft + 1;
      const bottomLeft = topLeft + grid.columns;
      const bottomRight = bottomLeft + 1;
      indices.push(topLeft, bottomLeft, topRight, topRight, bottomLeft, bottomRight);
    }
  }
  return Uint16Array.from(indices);
}

export function buildCorrectionMesh({
  frame,
  calibration,
  faces = [],
  previousDisplacement,
  options: customOptions = {},
}) {
  const options = { ...DEFAULT_OPTIONS, ...customOptions };
  const validation = validateCalibration(frame, calibration);
  if (!validation.valid) throw new Error(validation.reason);

  const grid = createGrid(frame, options.rows);
  const lensMap = createLensMap(frame, calibration, options.fitMode);
  const basePixels = grid.source.map((point) => lensMap.map(point));
  const base = basePixels.map((point) => ({
    x: point.x / frame.width,
    y: point.y / frame.height,
  }));
  const normalizedFaces = faces.map((face) => normalizeFace(face, frame));
  const faceModels = normalizedFaces.map((face) =>
    createFaceModel(face, frame, calibration, lensMap),
  );
  const count = grid.source.length;
  const dataWeights = new Float64Array(count);
  const rightX = new Float64Array(count);
  const rightY = new Float64Array(count);
  const previousX = previousDisplacement?.x?.length === count
    ? previousDisplacement.x
    : new Float64Array(count);
  const previousY = previousDisplacement?.y?.length === count
    ? previousDisplacement.y
    : new Float64Array(count);

  for (let index = 0; index < count; index += 1) {
    const sourcePoint = grid.source[index];
    const basePoint = basePixels[index];
    let faceWeightTotal = 0;
    let targetX = 0;
    let targetY = 0;
    let nearestMetric = Infinity;

    for (const model of faceModels) {
      const metric = ellipseMetric(sourcePoint, model.face);
      nearestMetric = Math.min(nearestMetric, metric);
      const weight =
        (1 - smoothstep(0.78, 1.24, metric)) * model.face.confidence;
      if (weight <= 0) continue;
      const correctionTarget = model.target(basePoint);
      const slimming = faceSlimDisplacement(
        sourcePoint,
        model.slimModel,
        options.faceSlimStrength,
      );
      const target = {
        x:
          basePoint.x +
          (correctionTarget.x - basePoint.x) * options.faceStrength +
          slimming.x,
        y:
          basePoint.y +
          (correctionTarget.y - basePoint.y) * options.faceStrength +
          slimming.y,
      };
      targetX += target.x * weight;
      targetY += target.y * weight;
      faceWeightTotal += weight;
    }

    const faceMask = clamp(faceWeightTotal, 0, 1);
    const backgroundMask = normalizedFaces.length === 0
      ? 1
      : smoothstep(1.15, 2.15, nearestMetric);
    let weight = options.residualAnchor;
    weight += options.identityAnchor * backgroundMask;

    if (faceWeightTotal > 1e-9) {
      const target = {
        x: targetX / faceWeightTotal,
        y: targetY / faceWeightTotal,
      };
      const faceAnchor = options.faceAnchor * faceMask;
      const displacementX = (target.x - basePoint.x) / frame.width;
      const displacementY = (target.y - basePoint.y) / frame.height;
      weight += faceAnchor;
      rightX[index] += faceAnchor * displacementX;
      rightY[index] += faceAnchor * displacementY;
    }

    const row = Math.floor(index / grid.columns);
    const column = index % grid.columns;
    if (
      row === 0 ||
      column === 0 ||
      row === grid.rows - 1 ||
      column === grid.columns - 1
    ) {
      weight += options.boundaryAnchor;
    }
    if (previousDisplacement) {
      weight += options.temporal;
      rightX[index] += options.temporal * previousX[index];
      rightY[index] += options.temporal * previousY[index];
    }
    dataWeights[index] = weight;
  }

  const operator = buildOperator(grid, dataWeights, options);
  const solvedX = solvePcg(operator, rightX, previousX, options);
  const solvedY = solvePcg(operator, rightY, previousY, options);
  const maximumDisplacement = 0.18;
  for (let index = 0; index < count; index += 1) {
    const magnitude = Math.hypot(solvedX.values[index], solvedY.values[index]);
    if (magnitude > maximumDisplacement) {
      const scale = maximumDisplacement / magnitude;
      solvedX.values[index] *= scale;
      solvedY.values[index] *= scale;
    }
  }

  const safe = safeVertices(base, solvedX.values, solvedY.values, grid);
  if (safe.safetyScale < 1) {
    for (let index = 0; index < count; index += 1) {
      solvedX.values[index] *= safe.safetyScale;
      solvedY.values[index] *= safe.safetyScale;
    }
  }

  return {
    ...grid,
    frame,
    base,
    vertices: safe.vertices,
    textureCoordinates: grid.source.map((point) => ({
      x: point.x / frame.width,
      y: point.y / frame.height,
    })),
    indices: createIndices(grid),
    displacement: { x: solvedX.values, y: solvedY.values },
    diagnostics: {
      faceCount: normalizedFaces.length,
      faceSlimStrength: options.faceSlimStrength,
      landmarkGuidedFaceCount: faceModels.filter(
        (model) => model.slimModel?.landmarkGuided,
      ).length,
      slimmingHandleCount: faceModels.reduce(
        (sum, model) => sum + (model.slimModel?.handles.length ?? 0),
        0,
      ),
      safetyScale: safe.safetyScale,
      minimumAreaRatio: safe.minimumAreaRatio,
      solverIterations: Math.max(solvedX.iterations, solvedY.iterations),
      lensScale: lensMap.scale,
      calibrationMinimumDeterminant: validation.minimumDeterminant,
    },
  };
}

export function warpPoint(mesh, sourcePoint) {
  const columnFloat = (sourcePoint.x / mesh.frame.width) * (mesh.columns - 1);
  const rowFloat = (sourcePoint.y / mesh.frame.height) * (mesh.rows - 1);
  const column = clamp(Math.floor(columnFloat), 0, mesh.columns - 2);
  const row = clamp(Math.floor(rowFloat), 0, mesh.rows - 2);
  const x = clamp(columnFloat - column, 0, 1);
  const y = clamp(rowFloat - row, 0, 1);
  const topLeft = row * mesh.columns + column;
  const topRight = topLeft + 1;
  const bottomLeft = topLeft + mesh.columns;
  const bottomRight = bottomLeft + 1;
  const interpolate = (key) => {
    const top = mesh.vertices[topLeft][key] * (1 - x) + mesh.vertices[topRight][key] * x;
    const bottom =
      mesh.vertices[bottomLeft][key] * (1 - x) + mesh.vertices[bottomRight][key] * x;
    return top * (1 - y) + bottom * y;
  };
  return {
    x: interpolate("x") * mesh.frame.width,
    y: interpolate("y") * mesh.frame.height,
  };
}

export { DEFAULT_OPTIONS };
