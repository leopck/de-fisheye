import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const appUrl = process.argv[2] ?? "http://127.0.0.1:4173/";
const faceFixturePath = process.argv[3];
const debuggingPort = 9333;
const profile = await mkdtemp(join(tmpdir(), "defish-browser-smoke-"));
const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--metrics-recording-only",
    "--no-pings",
    `--remote-debugging-port=${debuggingPort}`,
    `--user-data-dir=${profile}`,
    "--window-size=1440,1100",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);

let stderr = "";
chrome.stderr.on("data", (chunk) => {
  stderr += chunk.toString();
  if (stderr.length > 12000) stderr = stderr.slice(-12000);
});

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function poll(task, { timeoutMs = 20000, intervalMs = 100 } = {}) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      const result = await task();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  throw lastError ?? new Error(`Timed out after ${timeoutMs}ms.`);
}

class CdpClient {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      for (const listener of this.listeners.get(message.method) ?? []) {
        listener(message.params);
      }
    });
  }

  async ready() {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    const listeners = this.listeners.get(method) ?? [];
    listeners.push(listener);
    this.listeners.set(method, listeners);
  }

  waitFor(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}.`)), timeoutMs);
      const listener = (params) => {
        clearTimeout(timer);
        const listeners = this.listeners.get(method) ?? [];
        this.listeners.set(method, listeners.filter((candidate) => candidate !== listener));
        resolve(params);
      };
      this.on(method, listener);
    });
  }
}

let client;
try {
  const target = await poll(async () => {
    const response = await fetch(`http://127.0.0.1:${debuggingPort}/json/list`);
    const targets = await response.json();
    return targets.find((candidate) => candidate.type === "page");
  });
  client = new CdpClient(target.webSocketDebuggerUrl);
  await client.ready();

  const runtimeErrors = [];
  client.on("Runtime.exceptionThrown", (event) => {
    runtimeErrors.push(event.exceptionDetails?.text ?? "Unhandled exception");
  });
  client.on("Log.entryAdded", (event) => {
    if (["error", "warning"].includes(event.entry.level)) {
      runtimeErrors.push(event.entry.text);
    }
  });
  await Promise.all([
    client.send("Page.enable"),
    client.send("Runtime.enable"),
    client.send("Network.enable"),
    client.send("Log.enable"),
    client.send("Accessibility.enable"),
    client.send("DOM.enable"),
  ]);

  const evaluate = async (expression) => {
    const result = await client.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text ?? "Browser evaluation failed.");
    }
    return result.result.value;
  };
  const waitForApp = () =>
    poll(
      async () => {
        const status = await evaluate(`(() => ({
          title: document.title,
          detector: document.querySelector('#detector-status')?.textContent,
          mesh: document.querySelector('#mesh-status')?.textContent,
          detail: document.querySelector('#mesh-detail')?.textContent,
          faces: document.querySelector('#face-chip')?.textContent,
          offline: document.querySelector('#offline-badge')?.textContent.trim(),
          canvas: [document.querySelector('#output-canvas')?.width, document.querySelector('#output-canvas')?.height],
          deviceHidden: document.querySelector('#device-row')?.hidden,
          controlled: Boolean(navigator.serviceWorker?.controller)
        }))()`);
        return status.detector === "Face model ready" &&
          status.mesh === "Mesh validated" &&
          status.canvas[0] > 0 &&
          status.offline !== "Preparing offline" && status;
      },
      { timeoutMs: 30000, intervalMs: 150 },
    );

  const loaded = client.waitFor("Page.loadEventFired");
  await client.send("Page.navigate", { url: appUrl });
  await loaded;
  const onlineStatus = await waitForApp();

  await evaluate(`document.querySelector('#compare-button').click()`);
  const compareState = await evaluate(`({
    pressed: document.querySelector('#compare-button').getAttribute('aria-pressed'),
    label: document.querySelector('#compare-button').textContent.trim()
  })`);
  await evaluate(`document.querySelector('#compare-button').click()`);

  const controlResponse = await evaluate(`(async () => {
    const settle = () => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
    const canvasHash = () => {
      const canvas = document.querySelector('#output-canvas');
      const gl = canvas.getContext('webgl2');
      const pixels = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let hash = 2166136261;
      for (let index = 0; index < pixels.length; index += 97) {
        hash = Math.imul(hash ^ pixels[index], 16777619) >>> 0;
      }
      return hash;
    };
    const strength = document.querySelector('#strength-range');
    const slim = document.querySelector('#slim-range');
    const fov = document.querySelector('#fov-range');
    const initialHash = canvasHash();
    strength.value = '0';
    strength.dispatchEvent(new Event('input', { bubbles: true }));
    strength.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    const zeroStrengthHash = canvasHash();
    strength.value = '100';
    strength.dispatchEvent(new Event('input', { bubbles: true }));
    strength.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    const preSlimHash = canvasHash();
    slim.value = '75';
    slim.dispatchEvent(new Event('input', { bubbles: true }));
    slim.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    const slimmedHash = canvasHash();
    slim.value = '0';
    slim.dispatchEvent(new Event('input', { bubbles: true }));
    slim.dispatchEvent(new Event('change', { bubbles: true }));
    fov.value = '72';
    fov.dispatchEvent(new Event('input', { bubbles: true }));
    fov.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    const changedFovHash = canvasHash();
    document.querySelector('#reset-button').click();
    await settle();
    return {
      initialHash,
      zeroStrengthHash,
      preSlimHash,
      slimmedHash,
      changedFovHash,
      strengthOutput: document.querySelector('#strength-output').value,
      slimOutput: document.querySelector('#slim-output').value,
      fovOutput: document.querySelector('#fov-output').value,
    };
  })()`);

  await evaluate(`(async () => {
    const source = document.createElement('canvas');
    source.width = 320;
    source.height = 240;
    const context = source.getContext('2d');
    context.fillStyle = '#f00000';
    context.fillRect(0, 0, 160, 120);
    context.fillStyle = '#00e000';
    context.fillRect(160, 0, 160, 120);
    context.fillStyle = '#0000f0';
    context.fillRect(0, 120, 160, 120);
    context.fillStyle = '#e0e000';
    context.fillRect(160, 120, 160, 120);
    const blob = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'orientation-grid.png', { type: 'image/png' }));
    const input = document.querySelector('#photo-input');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);

  await poll(async () => {
    const status = await evaluate(`({
      source: document.querySelector('#source-chip').textContent,
      canvas: [document.querySelector('#output-canvas').width, document.querySelector('#output-canvas').height],
      mesh: document.querySelector('#mesh-status').textContent
    })`);
    return status.source === 'Local photo' &&
      status.canvas[0] === 320 && status.canvas[1] === 240 &&
      status.mesh === 'Mesh validated' && status;
  });
  const photoOrientation = await evaluate(`(() => {
    const canvas = document.querySelector('#output-canvas');
    const gl = canvas.getContext('webgl2');
    const sample = (x, yFromTop) => {
      const pixel = new Uint8Array(4);
      gl.readPixels(x, canvas.height - 1 - yFromTop, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return Array.from(pixel);
    };
    return {
      size: [canvas.width, canvas.height],
      topLeft: sample(80, 60),
      topRight: sample(240, 60),
      bottomLeft: sample(80, 180),
      bottomRight: sample(240, 180),
    };
  })()`);

  await evaluate(`(() => {
    const base64 = '/9j/4AAQSkZJRgABAgEASABIAAD/4QBiRXhpZgAATU0AKgAAAAgABQESAAMAAAABAAYAAAEaAAUAAAABAAAASgEbAAUAAAABAAAAUgEoAAMAAAABAAMAAAITAAMAAAABAAEAAAAAAAAAAAAcAAAAAQAAABwAAAAB/9sAhAABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAAQAAgDAREAAhEBAxEB/8QASwABAQAAAAAAAAAAAAAAAAAAAAsQAQAAAAAAAAAAAAAAAAAAAAABAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ/4AP/Z';
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'webkit-exif-rotation-6.jpg', { type: 'image/jpeg' }));
    const input = document.querySelector('#photo-input');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const exifOrientation = await poll(async () => {
    const status = await evaluate(`({
      source: document.querySelector('#source-chip').textContent,
      canvas: [document.querySelector('#output-canvas').width, document.querySelector('#output-canvas').height],
      mesh: document.querySelector('#mesh-status').textContent
    })`);
    return status.source === 'Local photo' &&
      status.canvas[0] === 16 && status.canvas[1] === 8 &&
      status.mesh === 'Mesh validated' && status;
  });

  let faceDetection = null;
  if (faceFixturePath) {
    const documentNode = await client.send("DOM.getDocument");
    const inputNode = await client.send("DOM.querySelector", {
      nodeId: documentNode.root.nodeId,
      selector: "#photo-input",
    });
    await client.send("DOM.setFileInputFiles", {
      nodeId: inputNode.nodeId,
      files: [faceFixturePath],
    });
    await evaluate(`document.querySelector('#photo-input').dispatchEvent(new Event('change', { bubbles: true }))`);
    faceDetection = await poll(async () => {
      const status = await evaluate(`({
        source: document.querySelector('#source-chip').textContent,
        faces: document.querySelector('#face-chip').textContent,
        detector: document.querySelector('#detector-status').textContent,
        detectorDetail: document.querySelector('#detector-detail').textContent,
        mesh: document.querySelector('#mesh-status').textContent
      })`);
      return status.source === 'Local photo' &&
        Number.parseInt(status.faces, 10) > 0 &&
        status.detectorDetail.includes('478 points') &&
        status.detector !== 'Scanning local photo' &&
        status.mesh === 'Mesh validated' && status;
    }, { timeoutMs: 30000, intervalMs: 150 });
  }

  let faceSlimResponse = null;
  if (faceFixturePath) {
    faceSlimResponse = await evaluate(`(async () => {
      const settle = () => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      );
      const canvasHash = () => {
        const canvas = document.querySelector('#output-canvas');
        const gl = canvas.getContext('webgl2');
        const pixels = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let hash = 2166136261;
        for (let index = 0; index < pixels.length; index += 97) {
          hash = Math.imul(hash ^ pixels[index], 16777619) >>> 0;
        }
        return hash;
      };
      const slider = document.querySelector('#slim-range');
      const before = canvasHash();
      slider.value = '70';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      const after = canvasHash();
      const detail = document.querySelector('#mesh-detail').textContent;
      const output = document.querySelector('#slim-output').value;
      return { before, after, detail, output };
    })()`);
    const slimScreenshot = await client.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    await writeFile(
      "/private/tmp/defish-face-slim-cdp.png",
      Buffer.from(slimScreenshot.data, "base64"),
    );
    await evaluate(`(async () => {
      document.querySelector('#reset-button').click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
  }

  const cacheEntries = await evaluate(`(async () => {
    const keys = await caches.keys();
    const entries = [];
    for (const key of keys) {
      const cache = await caches.open(key);
      entries.push(...(await cache.keys()).map(request => new URL(request.url).pathname));
    }
    return { keys, entries };
  })()`);
  const onlineScreenshot = await client.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile("/private/tmp/defish-online-cdp.png", Buffer.from(onlineScreenshot.data, "base64"));

  const accessibilityTree = await client.send("Accessibility.getFullAXTree");
  const interactiveRoles = new Set(["button", "checkbox", "combobox", "slider"]);
  const unnamedInteractiveNodes = accessibilityTree.nodes.filter(
    (node) => interactiveRoles.has(node.role?.value) && !node.name?.value?.trim(),
  );
  await client.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await delay(250);
  const mobileLayout = await evaluate(`({
    viewport: [innerWidth, innerHeight],
    scrollWidth: document.documentElement.scrollWidth,
    cameraVisible: Boolean(document.querySelector('#camera-button')?.getBoundingClientRect().width),
    controlsVisible: Boolean(document.querySelector('#controls-heading')?.getBoundingClientRect().width)
  })`);
  const mobileScreenshot = await client.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile("/private/tmp/defish-mobile-cdp.png", Buffer.from(mobileScreenshot.data, "base64"));
  await client.send("Emulation.clearDeviceMetricsOverride");
  await delay(150);

  await client.send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
    connectionType: "none",
  });
  const offlineLoaded = client.waitFor("Page.loadEventFired");
  await client.send("Page.reload", { ignoreCache: true });
  await offlineLoaded;
  const offlineStatus = await waitForApp();
  const offlineScreenshot = await client.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
  });
  await writeFile("/private/tmp/defish-offline-cdp.png", Buffer.from(offlineScreenshot.data, "base64"));

  const ignoredChromeNoise = [
    /WebGL.*software fallback/i,
    /GPU stall/i,
  ];
  const relevantErrors = runtimeErrors.filter(
    (message) => !ignoredChromeNoise.some((pattern) => pattern.test(message)),
  );
  const requiredCachePaths = [
    "/assets/app.js",
    "/assets/style.css",
    "/models/blaze_face_short_range.tflite",
    "/models/face_landmarker.task",
    "/wasm/vision_wasm_internal.wasm",
    "/wasm/vision_wasm_nosimd_internal.wasm",
  ];
  const missingCachePaths = requiredCachePaths.filter(
    (path) => !cacheEntries.entries.some((entry) => entry.endsWith(path)),
  );
  if (compareState.pressed !== "true") throw new Error("Before/after control did not toggle.");
  if (controlResponse.initialHash === controlResponse.zeroStrengthHash) {
    throw new Error("Face correction range did not change the rendered demo.");
  }
  if (controlResponse.zeroStrengthHash === controlResponse.changedFovHash) {
    throw new Error("FOV range did not change the rendered demo.");
  }
  if (controlResponse.preSlimHash === controlResponse.slimmedHash) {
    throw new Error("Face slimming range did not change the rendered demo.");
  }
  if (controlResponse.slimOutput !== "Off") {
    throw new Error(`Face slimming reset is wrong: ${controlResponse.slimOutput}`);
  }
  const colorNear = (actual, expected) => expected.every(
    (value, index) => Math.abs(actual[index] - value) <= 20,
  );
  if (!colorNear(photoOrientation.topLeft, [240, 0, 0, 255]) ||
      !colorNear(photoOrientation.topRight, [0, 224, 0, 255]) ||
      !colorNear(photoOrientation.bottomLeft, [0, 0, 240, 255]) ||
      !colorNear(photoOrientation.bottomRight, [224, 224, 0, 255])) {
    throw new Error(`Uploaded photo orientation is wrong: ${JSON.stringify(photoOrientation)}`);
  }
  if (exifOrientation.canvas[0] !== 16 || exifOrientation.canvas[1] !== 8) {
    throw new Error(`EXIF orientation was not applied: ${JSON.stringify(exifOrientation)}`);
  }
  if (faceFixturePath && !faceDetection) {
    throw new Error("The official MediaPipe portrait produced no face zone.");
  }
  if (faceFixturePath && faceSlimResponse.before === faceSlimResponse.after) {
    throw new Error("Landmark-guided face slimming did not change the portrait.");
  }
  if (faceFixturePath && !faceSlimResponse.detail.includes("Landmark slim")) {
    throw new Error(`Portrait did not use landmark slimming: ${faceSlimResponse.detail}`);
  }
  if (!onlineStatus.deviceHidden) throw new Error("Inactive camera selector is visible.");
  if (!offlineStatus.controlled) throw new Error("Offline reload is not service-worker controlled.");
  if (offlineStatus.detector !== "Face model ready") throw new Error("Detector did not load offline.");
  if (missingCachePaths.length) throw new Error(`Missing offline assets: ${missingCachePaths.join(", ")}`);
  if (relevantErrors.length) throw new Error(`Browser errors: ${relevantErrors.join(" | ")}`);
  if (unnamedInteractiveNodes.length) {
    throw new Error(`${unnamedInteractiveNodes.length} interactive accessibility nodes have no name.`);
  }
  if (mobileLayout.scrollWidth > mobileLayout.viewport[0]) {
    throw new Error(`Mobile layout overflows: ${mobileLayout.scrollWidth}px > ${mobileLayout.viewport[0]}px.`);
  }
  if (!mobileLayout.cameraVisible || !mobileLayout.controlsVisible) {
    throw new Error("A key mobile UI region is not visible.");
  }

  const report = {
    onlineStatus,
    compareState,
    controlResponse,
    photoOrientation,
    exifOrientation,
    faceDetection,
    faceSlimResponse,
    offlineStatus,
    cacheName: cacheEntries.keys,
    cachedAssetCount: cacheEntries.entries.length,
    accessibility: { unnamedInteractiveNodes: unnamedInteractiveNodes.length },
    mobileLayout,
    runtimeErrors: relevantErrors,
    screenshots: [
      "/private/tmp/defish-online-cdp.png",
      ...(faceFixturePath ? ["/private/tmp/defish-face-slim-cdp.png"] : []),
      "/private/tmp/defish-mobile-cdp.png",
      "/private/tmp/defish-offline-cdp.png",
    ],
  };
  await writeFile("/private/tmp/defish-browser-smoke.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  await client.send("Browser.close");
} catch (error) {
  console.error(error.stack ?? error.message);
  if (stderr) console.error(stderr.slice(-3000));
  chrome.kill("SIGTERM");
  process.exitCode = 1;
} finally {
  setTimeout(() => chrome.kill("SIGKILL"), 1500).unref();
}
