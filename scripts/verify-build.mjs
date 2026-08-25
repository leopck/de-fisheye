import { access, readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const required = [
  "dist/index.html",
  "dist/assets/app.js",
  "dist/assets/style.css",
  "dist/sw.js",
  "dist/manifest.webmanifest",
  "dist/icon.svg",
  "dist/icon-192.png",
  "dist/icon-512.png",
  "dist/models/blaze_face_short_range.tflite",
  "dist/models/face_landmarker.task",
  "dist/wasm/vision_wasm_internal.js",
  "dist/wasm/vision_wasm_internal.wasm",
  "dist/wasm/vision_wasm_nosimd_internal.js",
  "dist/wasm/vision_wasm_nosimd_internal.wasm",
];

await Promise.all(required.map((path) => access(resolve(root, path))));

const index = await readFile(resolve(root, "dist/index.html"), "utf8");
for (const path of ["./assets/app.js", "./assets/style.css", "./manifest.webmanifest"]) {
  if (!index.includes(path)) throw new Error(`Built index does not reference ${path}.`);
}

const files = await readdir(resolve(root, "dist/assets"));
const unexpectedChunks = files.filter(
  (file) => file.endsWith(".js") && file !== "app.js",
);
if (unexpectedChunks.length) {
  throw new Error(`Offline cache is missing generated chunks: ${unexpectedChunks.join(", ")}`);
}

console.log(`Verified ${required.length} offline build assets.`);
