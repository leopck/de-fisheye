import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

test("service worker precaches the local detector, every WASM fallback, and app shell", async () => {
  const worker = await readFile(resolve(root, "public/sw.js"), "utf8");
  const paths = [
    "./assets/app.js",
    "./assets/style.css",
    "./icon-192.png",
    "./icon-512.png",
    "./models/blaze_face_short_range.tflite",
    "./models/face_landmarker.task",
    "./wasm/vision_wasm_internal.js",
    "./wasm/vision_wasm_internal.wasm",
    "./wasm/vision_wasm_module_internal.js",
    "./wasm/vision_wasm_module_internal.wasm",
    "./wasm/vision_wasm_nosimd_internal.js",
    "./wasm/vision_wasm_nosimd_internal.wasm",
  ];
  for (const path of paths) assert.ok(worker.includes(path), `missing ${path}`);
  await Promise.all([
    access(resolve(root, "public/models/blaze_face_short_range.tflite")),
    access(resolve(root, "public/models/face_landmarker.task")),
    access(resolve(root, "public/wasm/vision_wasm_internal.wasm")),
    access(resolve(root, "public/wasm/vision_wasm_nosimd_internal.wasm")),
  ]);
});

test("runtime application source contains no remote fetch or CDN dependency", async () => {
  const source = await readFile(resolve(root, "src/main.js"), "utf8");
  const detector = await readFile(resolve(root, "src/face-detector.js"), "utf8");
  assert.doesNotMatch(source, /fetch\s*\(/);
  assert.doesNotMatch(detector, /https?:\/\//);
  assert.doesNotMatch(detector, /cdn\./i);
});
