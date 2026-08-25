import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const appUrl = process.argv[2] ?? "http://127.0.0.1:4173/";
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
    "/wasm/vision_wasm_internal.wasm",
    "/wasm/vision_wasm_nosimd_internal.wasm",
  ];
  const missingCachePaths = requiredCachePaths.filter(
    (path) => !cacheEntries.entries.some((entry) => entry.endsWith(path)),
  );
  if (compareState.pressed !== "true") throw new Error("Before/after control did not toggle.");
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
    offlineStatus,
    cacheName: cacheEntries.keys,
    cachedAssetCount: cacheEntries.entries.length,
    accessibility: { unnamedInteractiveNodes: unnamedInteractiveNodes.length },
    mobileLayout,
    runtimeErrors: relevantErrors,
    screenshots: [
      "/private/tmp/defish-online-cdp.png",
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
