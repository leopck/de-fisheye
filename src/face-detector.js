import { FaceDetector, FilesetResolver } from "@mediapipe/tasks-vision";

function assetUrl(path) {
  const root = new URL(import.meta.env.BASE_URL, window.location.href);
  return new URL(path, root).href;
}

export class LocalFaceDetector {
  constructor() {
    this.detector = null;
    this.mode = null;
    this.loading = null;
    this.operation = Promise.resolve();
  }

  async load() {
    if (this.detector) return this.detector;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const vision = await FilesetResolver.forVisionTasks(assetUrl("wasm/"));
      this.detector = await FaceDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: assetUrl("models/blaze_face_short_range.tflite"),
          delegate: "CPU",
        },
        runningMode: "VIDEO",
        minDetectionConfidence: 0.52,
        minSuppressionThreshold: 0.3,
      });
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

  normalizeResult(result, width, height) {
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
    this.mode = null;
    this.operation = Promise.resolve();
  }
}
