import { spawn } from "node:child_process";

const appUrl = process.argv[2] ?? "http://127.0.0.1:4173/";
const driverPort = 5567;
const driverUrl = `http://127.0.0.1:${driverPort}`;
const driver = spawn("/usr/bin/safaridriver", ["--port", String(driverPort)], {
  stdio: ["ignore", "ignore", "pipe"],
});

let driverError = "";
driver.stderr.on("data", (chunk) => {
  driverError += chunk.toString();
  if (driverError.length > 8000) driverError = driverError.slice(-8000);
});

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function poll(task, { timeoutMs = 30000, intervalMs = 200 } = {}) {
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

async function command(path, { method = "GET", body } = {}) {
  const response = await fetch(`${driverUrl}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  if (!response.ok || payload.value?.error) {
    throw new Error(payload.value?.message ?? `WebDriver returned HTTP ${response.status}.`);
  }
  return payload.value;
}

let sessionId;
try {
  await poll(async () => {
    const status = await command("/status");
    return status.ready && status;
  }, { timeoutMs: 15000 });

  const session = await command("/session", {
    method: "POST",
    body: {
      capabilities: {
        alwaysMatch: { browserName: "safari" },
      },
    },
  });
  sessionId = session.sessionId;
  const endpoint = (suffix) => `/session/${sessionId}${suffix}`;
  const execute = (script, args = []) => command(endpoint("/execute/sync"), {
    method: "POST",
    body: { script, args },
  });
  const executeAsync = (script, args = []) => command(endpoint("/execute/async"), {
    method: "POST",
    body: { script, args },
  });

  await command(endpoint("/timeouts"), {
    method: "POST",
    body: { script: 60000, pageLoad: 60000, implicit: 0 },
  });
  await command(endpoint("/url"), { method: "POST", body: { url: appUrl } });

  const initial = await poll(async () => {
    const status = await execute(`return {
      detector: document.querySelector('#detector-status')?.textContent,
      mesh: document.querySelector('#mesh-status')?.textContent,
      canvas: [document.querySelector('#output-canvas')?.width, document.querySelector('#output-canvas')?.height]
    };`);
    return status.detector === "Face model ready" &&
      status.mesh === "Mesh validated" && status.canvas[0] > 0 && status;
  }, { timeoutMs: 45000 });

  const controls = await executeAsync(`
    const done = arguments[arguments.length - 1];
    (async () => {
      const settle = () => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      );
      const hash = () => {
        const canvas = document.querySelector('#output-canvas');
        const gl = canvas.getContext('webgl2');
        const pixels = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let value = 2166136261;
        for (let index = 0; index < pixels.length; index += 97) {
          value = Math.imul(value ^ pixels[index], 16777619) >>> 0;
        }
        return value;
      };
      const strength = document.querySelector('#strength-range');
      const slim = document.querySelector('#slim-range');
      const fov = document.querySelector('#fov-range');
      const initialHash = hash();
      strength.value = '0';
      strength.dispatchEvent(new Event('input', { bubbles: true }));
      strength.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      const zeroStrengthHash = hash();
      strength.value = '100';
      strength.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
      const preSlimHash = hash();
      slim.value = '75';
      slim.dispatchEvent(new Event('input', { bubbles: true }));
      slim.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      const slimmedHash = hash();
      slim.value = '0';
      slim.dispatchEvent(new Event('input', { bubbles: true }));
      slim.dispatchEvent(new Event('change', { bubbles: true }));
      fov.value = '72';
      fov.dispatchEvent(new Event('input', { bubbles: true }));
      fov.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      const changedFovHash = hash();
      document.querySelector('#reset-button').click();
      await settle();
      return { initialHash, zeroStrengthHash, preSlimHash, slimmedHash, changedFovHash };
    })().then(done, error => done({ error: error.message }));
  `);
  if (controls.error) throw new Error(controls.error);

  const upload = await executeAsync(`
    const done = arguments[arguments.length - 1];
    (async () => {
      const source = document.createElement('canvas');
      source.width = 320;
      source.height = 240;
      const context = source.getContext('2d');
      context.fillStyle = '#f00000'; context.fillRect(0, 0, 160, 120);
      context.fillStyle = '#00e000'; context.fillRect(160, 0, 160, 120);
      context.fillStyle = '#0000f0'; context.fillRect(0, 120, 160, 120);
      context.fillStyle = '#e0e000'; context.fillRect(160, 120, 160, 120);
      const blob = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], 'orientation-grid.png', { type: 'image/png' }));
      const input = document.querySelector('#photo-input');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })().then(done, error => done({ error: error.message }));
  `);
  if (upload?.error) throw new Error(upload.error);

  await poll(async () => {
    const status = await execute(`return {
      source: document.querySelector('#source-chip')?.textContent,
      mesh: document.querySelector('#mesh-status')?.textContent,
      canvas: [document.querySelector('#output-canvas')?.width, document.querySelector('#output-canvas')?.height]
    };`);
    return status.source === "Local photo" && status.mesh === "Mesh validated" &&
      status.canvas[0] === 320 && status.canvas[1] === 240 && status;
  });

  const orientation = await execute(`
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
      bottomRight: sample(240, 180)
    };
  `);

  const exifUpload = await execute(`
    const base64 = '/9j/4AAQSkZJRgABAgEASABIAAD/4QBiRXhpZgAATU0AKgAAAAgABQESAAMAAAABAAYAAAEaAAUAAAABAAAASgEbAAUAAAABAAAAUgEoAAMAAAABAAMAAAITAAMAAAABAAEAAAAAAAAAAAAcAAAAAQAAABwAAAAB/9sAhAABAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAAQAAgDAREAAhEBAxEB/8QASwABAQAAAAAAAAAAAAAAAAAAAAsQAQAAAAAAAAAAAAAAAAAAAAABAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ/4AP/Z';
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'webkit-exif-rotation-6.jpg', { type: 'image/jpeg' }));
    const input = document.querySelector('#photo-input');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  `);
  if (exifUpload?.error) throw new Error(exifUpload.error);
  const exifOrientation = await poll(async () => {
    const status = await execute(`return {
      source: document.querySelector('#source-chip')?.textContent,
      mesh: document.querySelector('#mesh-status')?.textContent,
      canvas: [document.querySelector('#output-canvas')?.width, document.querySelector('#output-canvas')?.height]
    };`);
    return status.source === "Local photo" && status.mesh === "Mesh validated" &&
      status.canvas[0] === 16 && status.canvas[1] === 8 && status;
  });

  if (controls.initialHash === controls.zeroStrengthHash) {
    throw new Error("Safari strength range did not change the rendered frame.");
  }
  if (controls.zeroStrengthHash === controls.changedFovHash) {
    throw new Error("Safari FOV range did not change the rendered frame.");
  }
  if (controls.preSlimHash === controls.slimmedHash) {
    throw new Error("Safari face slimming range did not change the rendered frame.");
  }
  const colorNear = (actual, expected) => expected.every(
    (value, index) => Math.abs(actual[index] - value) <= 20,
  );
  if (!colorNear(orientation.topLeft, [240, 0, 0, 255]) ||
      !colorNear(orientation.topRight, [0, 224, 0, 255]) ||
      !colorNear(orientation.bottomLeft, [0, 0, 240, 255]) ||
      !colorNear(orientation.bottomRight, [224, 224, 0, 255])) {
    throw new Error(`Safari photo orientation is wrong: ${JSON.stringify(orientation)}`);
  }
  if (exifOrientation.canvas[0] !== 16 || exifOrientation.canvas[1] !== 8) {
    throw new Error(`Safari did not apply EXIF orientation: ${JSON.stringify(exifOrientation)}`);
  }

  console.log(JSON.stringify({ safari: true, initial, controls, orientation, exifOrientation }, null, 2));
} catch (error) {
  console.error(error.stack ?? error.message);
  if (driverError) console.error(driverError.trim());
  process.exitCode = 1;
} finally {
  if (sessionId) {
    await command(`/session/${sessionId}`, { method: "DELETE" }).catch(() => {});
  }
  driver.kill("SIGTERM");
  setTimeout(() => driver.kill("SIGKILL"), 1500).unref();
}
