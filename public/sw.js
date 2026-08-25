const CACHE_NAME = "defish-offline-v4";
const APP_SHELL = [
  "./",
  "./index.html",
  "./assets/app.js",
  "./assets/style.css",
  "./manifest.webmanifest",
  "./icon.svg",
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

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(APP_SHELL.map((path) => new URL(path, self.registration.scope))),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(event.request).then(async (cached) => {
      if (cached) return cached;
      try {
        const response = await fetch(event.request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(event.request, response.clone());
        }
        return response;
      } catch (error) {
        if (event.request.mode === "navigate") {
          return caches.match(new URL("./index.html", self.registration.scope));
        }
        throw error;
      }
    }),
  );
});
