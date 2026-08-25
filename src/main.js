import "./styles.css";
import { CameraController } from "./camera.js";
import { createProjectionDemo } from "./demo.js";
import { LocalFaceDetector } from "./face-detector.js";
import { validateCalibration } from "./math/lens.js";
import { buildCorrectionMesh, warpPoint } from "./math/mesh.js";
import { decodePhotoFile, detectPhotoFaces } from "./photo-pipeline.js";
import { MeshRenderer } from "./render/webgl-renderer.js";
import { FaceTracker, intersectionOverUnion } from "./tracking.js";

const PROFILE_KEY = "defish-camera-profile-v1";
const DEFAULT_PROFILE = Object.freeze({
  diagonalFovDeg: 96,
  opticalCenterX: 0.5,
  opticalCenterY: 0.5,
  lens: { k1: 0, k2: 0, k3: 0, p1: 0, p2: 0 },
  strength: 100,
  faceSlim: 0,
  fitMode: "contain",
  mirror: true,
  autoDetect: true,
  guides: true,
});

const elements = Object.fromEntries(
  [
    "camera-video", "output-canvas", "guide-canvas", "camera-stage", "camera-button",
    "capture-button", "photo-input", "demo-button", "compare-button", "device-row",
    "camera-select", "camera-settings", "source-chip", "face-chip", "fps-chip",
    "stage-hint", "strength-range", "strength-output", "slim-range", "slim-output",
    "fov-range", "fov-output",
    "fit-select", "mirror-toggle", "auto-toggle", "guides-toggle", "mark-face-button",
    "clear-faces-button", "reset-button", "center-x-input", "center-y-input", "k1-input",
    "k2-input", "k3-input", "p1-input", "p2-input", "calibration-status",
    "calibration-summary", "detector-status", "detector-detail", "detector-led",
    "mesh-status", "mesh-detail",
    "mesh-led", "offline-badge", "toast",
  ].map((id) => [id, document.getElementById(id)]),
);

const profile = loadProfile();
const renderer = new MeshRenderer(elements["output-canvas"]);
const camera = new CameraController(elements["camera-video"]);
const detector = new LocalFaceDetector();
const tracker = new FaceTracker();

const state = {
  source: null,
  sourceKind: null,
  frame: null,
  detectedFaces: [],
  manualFaces: [],
  mesh: null,
  previousDisplacement: null,
  showOriginal: false,
  detectorReady: false,
  detectionBusy: false,
  lastDetectionAt: -Infinity,
  marking: false,
  showOriginalBeforeMarking: null,
  selection: null,
  sourceVersion: 0,
  staticDetectionBusy: false,
  staticScanId: 0,
  meshScheduled: false,
  resetTemporalOnNextMesh: true,
  toastTimer: null,
  framesSinceFps: 0,
  fpsStartedAt: performance.now(),
};

function loadProfile() {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_KEY));
    return {
      ...DEFAULT_PROFILE,
      ...saved,
      lens: { ...DEFAULT_PROFILE.lens, ...(saved?.lens ?? {}) },
    };
  } catch {
    return structuredClone(DEFAULT_PROFILE);
  }
}

function saveProfile() {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
}

function currentCalibration() {
  return {
    diagonalFovDeg: profile.diagonalFovDeg,
    opticalCenterX: profile.opticalCenterX,
    opticalCenterY: profile.opticalCenterY,
    lens: { ...profile.lens },
  };
}

function syncControls() {
  elements["strength-range"].value = profile.strength;
  elements["strength-output"].value = `${profile.strength}%`;
  elements["slim-range"].value = profile.faceSlim;
  elements["slim-output"].value = profile.faceSlim === 0 ? "Off" : `${profile.faceSlim}%`;
  elements["fov-range"].value = profile.diagonalFovDeg;
  elements["fov-output"].value = `${profile.diagonalFovDeg}°`;
  elements["fit-select"].value = profile.fitMode;
  elements["mirror-toggle"].checked = profile.mirror;
  elements["auto-toggle"].checked = profile.autoDetect;
  elements["guides-toggle"].checked = profile.guides;
  elements["center-x-input"].value = profile.opticalCenterX;
  elements["center-y-input"].value = profile.opticalCenterY;
  for (const coefficient of ["k1", "k2", "k3", "p1", "p2"]) {
    elements[`${coefficient}-input`].value = profile.lens[coefficient];
  }
  updateMirroring();
}

function shouldMirror() {
  return profile.mirror && state.sourceKind === "camera";
}

function updateMirroring() {
  elements["camera-stage"].classList.toggle("mirrored", shouldMirror());
}

function showToast(message) {
  clearTimeout(state.toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  state.toastTimer = setTimeout(() => elements.toast.classList.remove("visible"), 2600);
}

function hideToast() {
  clearTimeout(state.toastTimer);
  elements.toast.classList.remove("visible");
  elements.toast.textContent = "";
}

function normalizedToPixels(face) {
  return {
    ...face,
    x: face.x * state.frame.width,
    y: face.y * state.frame.height,
    width: face.width * state.frame.width,
    height: face.height * state.frame.height,
    landmarks: face.landmarks?.map((point) => ({
      x: point.x * state.frame.width,
      y: point.y * state.frame.height,
      z: point.z,
    })),
  };
}

function activeFaces() {
  const manual = state.manualFaces;
  const automatic = profile.autoDetect
    ? state.detectedFaces.filter(
        (face) => !manual.some((zone) => intersectionOverUnion(face, zone) > 0.35),
      )
    : [];
  return [...manual, ...automatic];
}

function identityVersion(mesh) {
  return { ...mesh, vertices: mesh.textureCoordinates };
}

function applyVisibleMesh() {
  if (!state.mesh) return;
  renderer.setMesh(state.showOriginal ? identityVersion(state.mesh) : state.mesh);
  renderCurrentSource();
  drawGuides();
}

function scheduleMesh({ resetTemporal = false } = {}) {
  state.resetTemporalOnNextMesh ||= resetTemporal;
  if (state.meshScheduled || !state.frame) return;
  state.meshScheduled = true;
  requestAnimationFrame(() => {
    state.meshScheduled = false;
    rebuildMesh();
  });
}

function rebuildMesh() {
  if (!state.frame) return;
  const calibration = currentCalibration();
  const validation = validateCalibration(state.frame, calibration);
  if (!validation.valid) {
    elements["calibration-status"].textContent = validation.reason;
    elements["calibration-status"].classList.add("invalid");
    elements["mesh-led"].className = "status-led error";
    elements["mesh-status"].textContent = "Profile rejected";
    return;
  }

  try {
    const faces = activeFaces().map(normalizedToPixels);
    state.mesh = buildCorrectionMesh({
      frame: state.frame,
      calibration,
      faces,
      previousDisplacement:
        state.sourceKind === "camera" && !state.resetTemporalOnNextMesh
          ? state.previousDisplacement
          : undefined,
      options: {
        faceStrength: profile.strength / 100,
        faceSlimStrength: profile.faceSlim / 100,
        fitMode: profile.fitMode,
      },
    });
    state.resetTemporalOnNextMesh = false;
    state.previousDisplacement = state.mesh.displacement;
    renderer.resize(state.frame.width, state.frame.height);
    elements["camera-stage"].style.aspectRatio = `${state.frame.width} / ${state.frame.height}`;
    elements["guide-canvas"].width = state.frame.width;
    elements["guide-canvas"].height = state.frame.height;
    elements["face-chip"].textContent = `${faces.length} face zone${faces.length === 1 ? "" : "s"}`;
    elements["mesh-led"].className = "status-led";
    elements["mesh-status"].textContent = "Mesh validated";
    const slimMethod = profile.faceSlim > 0
      ? state.mesh.diagnostics.landmarkGuidedFaceCount > 0
        ? "Landmark slim · "
        : "Zone slim · "
      : "";
    elements["mesh-detail"].textContent = slimMethod +
      (state.mesh.diagnostics.safetyScale < 0.999
        ? `Safety-limited to ${Math.round(state.mesh.diagnostics.safetyScale * 100)}%`
        : `Min cell area ${Math.round(state.mesh.diagnostics.minimumAreaRatio * 100)}%`);
    elements["calibration-status"].textContent = "Profile is bijective across the frame.";
    elements["calibration-status"].classList.remove("invalid");
    const lensValues = Object.values(profile.lens).some((value) => Math.abs(value) > 1e-8);
    elements["calibration-summary"].textContent = lensValues ? "Custom profile" : "Neutral profile";
    applyVisibleMesh();
  } catch (error) {
    elements["mesh-led"].className = "status-led error";
    elements["mesh-status"].textContent = "Mesh unavailable";
    elements["mesh-detail"].textContent = error.message;
  }
}

function renderCurrentSource() {
  if (!state.source || !state.mesh) return;
  if (state.sourceKind === "camera" && elements["camera-video"].readyState < 2) return;
  renderer.render(state.source, { dynamic: state.sourceKind === "camera" });
}

function displayPoint(point) {
  const warped = state.showOriginal || !state.mesh
    ? point
    : warpPoint(state.mesh, point);
  return shouldMirror()
    ? { x: state.frame.width - warped.x, y: warped.y }
    : warped;
}

function drawGuides() {
  if (!state.frame) return;
  const canvas = elements["guide-canvas"];
  const context = canvas.getContext("2d");
  context.clearRect(0, 0, canvas.width, canvas.height);
  if (!profile.guides && !state.marking) return;

  for (const face of activeFaces()) {
    const pixelFace = normalizedToPixels(face);
    const corners = [
      { x: pixelFace.x, y: pixelFace.y },
      { x: pixelFace.x + pixelFace.width, y: pixelFace.y },
      { x: pixelFace.x + pixelFace.width, y: pixelFace.y + pixelFace.height },
      { x: pixelFace.x, y: pixelFace.y + pixelFace.height },
    ].map(displayPoint);
    context.save();
    context.strokeStyle = face.manual ? "#b8ff52" : "#81ddd2";
    context.fillStyle = face.manual ? "#b8ff52" : "#81ddd2";
    context.lineWidth = Math.max(2, state.frame.width / 640);
    context.setLineDash([8, 7]);
    context.beginPath();
    context.moveTo(corners[0].x, corners[0].y);
    corners.slice(1).forEach((point) => context.lineTo(point.x, point.y));
    context.closePath();
    context.stroke();
    context.setLineDash([]);
    const label = face.manual ? "manual" : `${Math.round(face.confidence * 100)}%`;
    context.font = `${Math.max(11, state.frame.width / 100)}px system-ui, sans-serif`;
    context.fillText(label, corners[0].x + 5, Math.max(15, corners[0].y - 7));
    context.restore();
  }

  if (state.selection) {
    const first = displayPoint(state.selection.start);
    const second = displayPoint(state.selection.end);
    context.strokeStyle = "#b8ff52";
    context.lineWidth = Math.max(2, state.frame.width / 640);
    context.setLineDash([10, 6]);
    context.strokeRect(first.x, first.y, second.x - first.x, second.y - first.y);
  }
}

function setSource(source, kind, width, height, manualFaces = []) {
  state.source = source;
  state.sourceKind = kind;
  state.sourceVersion += 1;
  state.frame = { width, height };
  state.manualFaces = manualFaces;
  state.detectedFaces = [];
  state.previousDisplacement = null;
  state.resetTemporalOnNextMesh = true;
  tracker.reset();
  elements["source-chip"].textContent =
    kind === "camera" ? "Front camera · local" : kind === "photo" ? "Local photo" : "Validation demo";
  updateMirroring();
  scheduleMesh({ resetTemporal: true });
}

function showDemo() {
  camera.stop();
  elements["camera-button"].innerHTML = '<span class="button-icon camera-icon" aria-hidden="true"></span>Start front camera';
  elements["device-row"].hidden = true;
  const demo = createProjectionDemo();
  setSource(demo.canvas, "demo", demo.canvas.width, demo.canvas.height, demo.faces);
}

async function startCamera(deviceId) {
  elements["camera-button"].disabled = true;
  try {
    const settings = await camera.start(deviceId);
    setSource(
      elements["camera-video"],
      "camera",
      elements["camera-video"].videoWidth,
      elements["camera-video"].videoHeight,
    );
    elements["camera-button"].innerHTML = '<span class="button-icon camera-icon" aria-hidden="true"></span>Stop camera';
    elements["camera-settings"].textContent = `${settings.width ?? "?"}×${settings.height ?? "?"} · ${Math.round(settings.frameRate ?? 0)} fps · ${settings.facingMode ?? "camera"}`;
    const devices = await camera.devices();
    elements["camera-select"].replaceChildren(
      ...devices.map((device, index) => {
        const option = document.createElement("option");
        option.value = device.deviceId;
        option.textContent = device.label || `Camera ${index + 1}`;
        option.selected = device.deviceId === settings.deviceId;
        return option;
      }),
    );
    elements["device-row"].hidden = devices.length < 2;
    showToast("Camera frames stay inside this browser.");
  } catch (error) {
    showToast(
      error.name === "NotAllowedError"
        ? "Camera permission was not granted. The demo and photo mode still work."
        : `Camera could not start: ${error.message}`,
    );
  } finally {
    elements["camera-button"].disabled = false;
  }
}

async function detectStaticImage(source) {
  if (!profile.autoDetect || source !== state.source || state.sourceKind !== "photo") return;
  const sourceVersion = state.sourceVersion;
  const frame = { ...state.frame };
  const scanId = ++state.staticScanId;
  state.staticDetectionBusy = true;
  elements["detector-status"].textContent = "Scanning local photo";
  let finalStatus = "Face model ready";
  try {
    const detections = await detectPhotoFaces({
      detector,
      source,
      frame,
      enabled: profile.autoDetect,
    });
    if (sourceVersion !== state.sourceVersion || source !== state.source) return;
    state.detectorReady = true;
    state.detectedFaces = tracker.update(detections, performance.now());
    if (state.detectedFaces.length === 0) {
      finalStatus = "No face found · mark one";
      showToast("No face was found. Tap “Mark a missed face” and draw around it.");
    }
    scheduleMesh({ resetTemporal: true });
  } catch (error) {
    if (sourceVersion !== state.sourceVersion || source !== state.source) return;
    finalStatus = "Photo scan failed · mark one";
    showToast(`Face scan unavailable: ${error.message}. You can mark the face manually.`);
  } finally {
    if (scanId === state.staticScanId) {
      state.staticDetectionBusy = false;
      elements["detector-status"].textContent = finalStatus;
    }
  }
}

async function openPhoto(file) {
  try {
    hideToast();
    elements["detector-status"].textContent = "Opening local photo";
    const photo = await decodePhotoFile(file, {
      maxDimension: Math.min(4096, renderer.maximumTextureSize),
    });
    camera.stop();
    elements["device-row"].hidden = true;
    elements["camera-button"].innerHTML = '<span class="button-icon camera-icon" aria-hidden="true"></span>Start front camera';
    setSource(photo.source, "photo", photo.width, photo.height);
    if (photo.resized) {
      showToast(`Large photo fitted to ${photo.width}×${photo.height} for this device.`);
    }
    await detectStaticImage(photo.source);
  } catch (error) {
    elements["detector-status"].textContent = state.detectorReady
      ? "Face model ready"
      : "Loading face model";
    showToast(`Photo could not be opened: ${error.message}`);
  }
}

function rawPointFromPointer(event) {
  const rectangle = elements["guide-canvas"].getBoundingClientRect();
  let x = ((event.clientX - rectangle.left) / rectangle.width) * state.frame.width;
  const y = ((event.clientY - rectangle.top) / rectangle.height) * state.frame.height;
  if (shouldMirror()) x = state.frame.width - x;
  return {
    x: Math.min(state.frame.width, Math.max(0, x)),
    y: Math.min(state.frame.height, Math.max(0, y)),
  };
}

function setMarking(enabled) {
  if (enabled) state.showOriginalBeforeMarking = state.showOriginal;
  state.marking = enabled;
  elements["mark-face-button"].setAttribute("aria-pressed", String(enabled));
  elements["mark-face-button"].textContent = enabled ? "Cancel marking" : "Mark a missed face";
  elements["guide-canvas"].classList.toggle("marking", enabled);
  elements["stage-hint"].hidden = !enabled;
  if (enabled && !state.showOriginal) {
    state.showOriginal = true;
    updateCompareButton();
    applyVisibleMesh();
  }
  if (!enabled && state.showOriginalBeforeMarking != null) {
    state.showOriginal = state.showOriginalBeforeMarking;
    state.showOriginalBeforeMarking = null;
    state.selection = null;
    updateCompareButton();
    applyVisibleMesh();
  }
  drawGuides();
}

function updateCompareButton() {
  elements["compare-button"].setAttribute("aria-pressed", String(state.showOriginal));
  elements["compare-button"].lastChild.textContent = state.showOriginal
    ? " Show corrected"
    : " Show original";
}

function updateProfileFromAdvanced() {
  profile.opticalCenterX = Number(elements["center-x-input"].value);
  profile.opticalCenterY = Number(elements["center-y-input"].value);
  for (const coefficient of ["k1", "k2", "k3", "p1", "p2"]) {
    profile.lens[coefficient] = Number(elements[`${coefficient}-input`].value);
  }
  saveProfile();
  scheduleMesh({ resetTemporal: true });
}

function bindControls() {
  const updateStrength = (event) => {
    profile.strength = Number(event.target.value);
    elements["strength-output"].value = `${profile.strength}%`;
    scheduleMesh({ resetTemporal: true });
  };
  elements["strength-range"].addEventListener("input", updateStrength);
  elements["strength-range"].addEventListener("change", (event) => {
    updateStrength(event);
    saveProfile();
  });

  const updateSlim = (event) => {
    profile.faceSlim = Number(event.target.value);
    elements["slim-output"].value = profile.faceSlim === 0
      ? "Off"
      : `${profile.faceSlim}%`;
    scheduleMesh({ resetTemporal: true });
  };
  elements["slim-range"].addEventListener("input", updateSlim);
  elements["slim-range"].addEventListener("change", (event) => {
    updateSlim(event);
    saveProfile();
  });

  const updateFov = (event) => {
    profile.diagonalFovDeg = Number(event.target.value);
    elements["fov-output"].value = `${profile.diagonalFovDeg}°`;
    scheduleMesh({ resetTemporal: true });
  };
  elements["fov-range"].addEventListener("input", updateFov);
  elements["fov-range"].addEventListener("change", (event) => {
    updateFov(event);
    saveProfile();
  });
  elements["fit-select"].addEventListener("change", (event) => {
    profile.fitMode = event.target.value;
    saveProfile();
    scheduleMesh({ resetTemporal: true });
  });
  elements["mirror-toggle"].addEventListener("change", (event) => {
    profile.mirror = event.target.checked;
    saveProfile();
    updateMirroring();
    drawGuides();
  });
  elements["auto-toggle"].addEventListener("change", (event) => {
    profile.autoDetect = event.target.checked;
    saveProfile();
    scheduleMesh({ resetTemporal: true });
    if (profile.autoDetect && state.sourceKind === "photo") detectStaticImage(state.source);
  });
  elements["guides-toggle"].addEventListener("change", (event) => {
    profile.guides = event.target.checked;
    saveProfile();
    drawGuides();
  });
  for (const id of ["center-x-input", "center-y-input", "k1-input", "k2-input", "k3-input", "p1-input", "p2-input"]) {
    elements[id].addEventListener("change", updateProfileFromAdvanced);
  }
  elements["reset-button"].addEventListener("click", () => {
    Object.assign(profile, structuredClone(DEFAULT_PROFILE));
    syncControls();
    saveProfile();
    scheduleMesh({ resetTemporal: true });
    showToast("Correction profile reset.");
  });
  elements["compare-button"].addEventListener("click", () => {
    state.showOriginal = !state.showOriginal;
    updateCompareButton();
    applyVisibleMesh();
  });
  elements["camera-button"].addEventListener("click", () => {
    if (camera.active) showDemo();
    else startCamera();
  });
  elements["camera-select"].addEventListener("change", (event) => startCamera(event.target.value));
  elements["demo-button"].addEventListener("click", showDemo);
  elements["photo-input"].addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (file) openPhoto(file);
    event.target.value = "";
  });
  elements["capture-button"].addEventListener("click", async () => {
    try {
      renderCurrentSource();
      const blob = await renderer.toBlob({ mirrored: shouldMirror() });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `defish-${new Date().toISOString().replaceAll(":", "-")}.png`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      showToast("Corrected PNG saved locally.");
    } catch (error) {
      showToast(`Photo could not be saved: ${error.message}`);
    }
  });
  elements["mark-face-button"].addEventListener("click", () => setMarking(!state.marking));
  elements["clear-faces-button"].addEventListener("click", () => {
    state.manualFaces = [];
    scheduleMesh({ resetTemporal: true });
  });

  const guide = elements["guide-canvas"];
  guide.addEventListener("pointerdown", (event) => {
    if (!state.marking || !state.frame) return;
    guide.setPointerCapture(event.pointerId);
    const point = rawPointFromPointer(event);
    state.selection = { start: point, end: point };
    drawGuides();
  });
  guide.addEventListener("pointermove", (event) => {
    if (!state.selection) return;
    state.selection.end = rawPointFromPointer(event);
    drawGuides();
  });
  guide.addEventListener("pointerup", (event) => {
    if (!state.selection) return;
    state.selection.end = rawPointFromPointer(event);
    let left = Math.min(state.selection.start.x, state.selection.end.x);
    let top = Math.min(state.selection.start.y, state.selection.end.y);
    let width = Math.abs(state.selection.end.x - state.selection.start.x);
    let height = Math.abs(state.selection.end.y - state.selection.start.y);
    if (width < state.frame.width * 0.04 || height < state.frame.height * 0.04) {
      width = state.frame.width * 0.2;
      height = width;
      left = state.selection.end.x - width / 2;
      top = state.selection.end.y - height / 2;
    }
    state.manualFaces.push({
      id: `manual-${Date.now()}`,
      x: left / state.frame.width,
      y: top / state.frame.height,
      width: width / state.frame.width,
      height: height / state.frame.height,
      confidence: 1,
      manual: true,
    });
    state.selection = null;
    setMarking(false);
    scheduleMesh({ resetTemporal: true });
  });
}

async function loadDetector() {
  try {
    await detector.load();
    state.detectorReady = true;
    elements["detector-led"].className = "status-led";
    elements["detector-detail"].textContent = detector.hasLandmarks
      ? "478 points · local after load"
      : "Compatibility zones · local after load";
    if (!state.staticDetectionBusy) {
      elements["detector-status"].textContent = "Face model ready";
    }
  } catch (error) {
    elements["detector-led"].className = "status-led error";
    elements["detector-status"].textContent = "Use manual face zones";
    elements["detector-detail"].textContent = "Automatic model unavailable";
    showToast(`Automatic detector unavailable: ${error.message}`);
  }
}

async function registerOfflineWorker() {
  const badge = elements["offline-badge"];
  const updateNetworkState = () => {
    if (!navigator.onLine) {
      badge.classList.add("offline");
      badge.lastChild.textContent = " Offline now";
    }
  };
  window.addEventListener("offline", updateNetworkState);
  window.addEventListener("online", () => {
    if (badge.dataset.ready === "true") badge.lastChild.textContent = " Offline ready";
  });

  if (!("serviceWorker" in navigator)) {
    badge.lastChild.textContent = " Offline unsupported";
    return;
  }
  if (!import.meta.env.PROD) {
    badge.lastChild.textContent = " Offline in production build";
    return;
  }
  try {
    await navigator.serviceWorker.register(new URL("sw.js", window.location.href), {
      scope: "./",
    });
    await navigator.serviceWorker.ready;
    badge.dataset.ready = "true";
    badge.classList.add("offline");
    badge.lastChild.textContent = navigator.onLine ? " Offline ready" : " Offline now";
  } catch {
    badge.lastChild.textContent = " Offline cache failed";
  }
}

function animationLoop(timestamp) {
  if (state.sourceKind === "camera" && camera.active && state.source?.readyState >= 2) {
    if (
      state.frame.width !== state.source.videoWidth ||
      state.frame.height !== state.source.videoHeight
    ) {
      setSource(state.source, "camera", state.source.videoWidth, state.source.videoHeight);
    }
    renderCurrentSource();
    state.framesSinceFps += 1;
    const elapsed = timestamp - state.fpsStartedAt;
    if (elapsed >= 1000) {
      elements["fps-chip"].textContent = `${Math.round((state.framesSinceFps * 1000) / elapsed)} fps`;
      state.framesSinceFps = 0;
      state.fpsStartedAt = timestamp;
    }
    if (
      profile.autoDetect &&
      state.detectorReady &&
      !state.detectionBusy &&
      timestamp - state.lastDetectionAt >= 130
    ) {
      state.detectionBusy = true;
      state.lastDetectionAt = timestamp;
      detector
        .detectVideo(state.source, timestamp)
        .then((detections) => {
          state.detectedFaces = tracker.update(detections, timestamp);
          scheduleMesh();
        })
        .catch(() => {})
        .finally(() => {
          state.detectionBusy = false;
        });
    }
  }
  requestAnimationFrame(animationLoop);
}

syncControls();
bindControls();
showDemo();
loadDetector();
registerOfflineWorker();
requestAnimationFrame(animationLoop);
