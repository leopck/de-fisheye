export function buildCameraConstraints(deviceId) {
  return {
    audio: false,
    video: {
      ...(deviceId
        ? { deviceId: { exact: deviceId } }
        : { facingMode: { ideal: "user" } }),
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30, max: 60 },
      resizeMode: { ideal: "none" },
    },
  };
}

export class CameraController {
  constructor(video) {
    this.video = video;
    this.stream = null;
  }

  async start(deviceId) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Camera access is unavailable in this browser.");
    }
    this.stop();
    this.stream = await navigator.mediaDevices.getUserMedia(
      buildCameraConstraints(deviceId),
    );
    this.video.srcObject = this.stream;
    await this.video.play();
    if (!this.video.videoWidth) {
      await new Promise((resolve) =>
        this.video.addEventListener("loadedmetadata", resolve, { once: true }),
      );
    }
    return this.settings();
  }

  settings() {
    return this.stream?.getVideoTracks()[0]?.getSettings() ?? {};
  }

  async devices() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === "videoinput");
  }

  stop() {
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  get active() {
    return Boolean(this.stream?.active);
  }
}
