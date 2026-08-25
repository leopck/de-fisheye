import {
  FaceDetector,
  FaceLandmarker,
  FilesetResolver,
} from "@mediapipe/tasks-vision";
import { MEDIAPIPE_FACE_OVAL_INDICES } from "./math/face-slim.js";

function assetUrl(path) {
  const root = new URL(import.meta.env.BASE_URL, window.location.href);
  return new URL(path, root).href;
}

export class LocalFaceDetector {
  constructor() {
    this.detector = null;
    this.detectorKind = null;
    this.mode = null;
    this.loading = null;
    this.operation = Promise.resolve();
  }

  async load() {
    if (this.detector) return this.detector;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const vision = await FilesetResolver.forVisionTasks(assetUrl("wasm/"));
      try {
        this.detector = await FaceLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: assetUrl("models/face_landmarker.task"),
            delegate: "CPU",
          },
          runningMode: "VIDEO",
          numFaces: 6,
          minFaceDetectionConfidence: 0.5,
          minFacePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: false,
        });
        this.detectorKind = "landmarks";
      } catch {
        // Keep box-based correction and manual slimming available on older
        // Safari/WebAssembly combinations that cannot initialize Face Landmarker.
        this.detector = await FaceDetector.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: assetUrl("models/blaze_face_short_range.tflite"),
            delegate: "CPU",
          },
          runningMode: "VIDEO",
          minDetectionConfidence: 0.52,
          minSuppressionThreshold: 0.3,
        });
        this.detectorKind = "boxes";
      }
      this.mode = "VIDEO";
      return this.detector;
    })();
    try {
      return await this.loading;
    } finally {
      this.loading = null;
    }
  }

  async ensureMode(mode) {
    await this.load();
    if (this.mode === mode) return;
    await this.detector.setOptions({ runningMode: mode });
    this.mode = mode;
  }

  normalizeBoxResult(result, width, height) {
    return (result.detections ?? []).map((detection, index) => {
      const box = detection.boundingBox;
      return {
        detectorId: index,
        x: box.originX / width,
        y: box.originY / height,
        width: box.width / width,
        height: box.height / height,
        confidence: detection.categories?.[0]?.score ?? 0.5,
        keypoints: (detection.keypoints ?? []).map((point) => ({
          x: point.x,
          y: point.y,
        })),
      };
    });
  }

  normalizeLandmarkResult(result) {
    return (result.faceLandmarks ?? []).flatMap((landmarks, index) => {
      const contour = MEDIAPIPE_FACE_OVAL_INDICES
        .map((landmarkIndex) => landmarks[landmarkIndex])
        .filter((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y));
      if (contour.length < 12) return [];

      const xs = contour.map((point) => point.x);
      const ys = contour.map((point) => point.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const width = Math.max(1e-4, maxX - minX);
      const height = Math.max(1e-4, maxY - minY);
      const paddingX = width * 0.08;
      const paddingY = height * 0.08;
      const keypointIndices = [33, 263, 1, 13, 234, 454];

      return [{
        detectorId: index,
        x: minX - paddingX,
        y: minY - paddingY,
        width: width + paddingX * 2,
        height: height + paddingY * 2,
        confidence: 1,
        keypoints: keypointIndices.map((landmarkIndex) => ({
          x: landmarks[landmarkIndex].x,
          y: landmarks[landmarkIndex].y,
        })),
        landmarks: landmarks.map((point) => ({
          x: point.x,
          y: point.y,
          z: point.z,
        })),
      }];
    });
  }

  normalizeResult(result, width, height) {
    return this.detectorKind === "landmarks"
      ? this.normalizeLandmarkResult(result)
      : this.normalizeBoxResult(result, width, height);
  }

  get hasLandmarks() {
    return this.detectorKind === "landmarks";
  }

  async detectVideo(video, timestampMs = performance.now()) {
    return this.enqueue(async () => {
      await this.ensureMode("VIDEO");
      const result = this.detector.detectForVideo(video, timestampMs);
      return this.normalizeResult(result, video.videoWidth, video.videoHeight);
    });
  }

  async detectImage(image, width, height) {
    return this.enqueue(async () => {
      await this.ensureMode("IMAGE");
      const result = this.detector.detect(image);
      return this.normalizeResult(result, width, height);
    });
  }

  enqueue(operation) {
    const result = this.operation.then(operation, operation);
    this.operation = result.catch(() => {});
    return result;
  }

  close() {
    this.detector?.close();
    this.detector = null;
    this.detectorKind = null;
    this.mode = null;
    this.operation = Promise.resolve();
  }
}
