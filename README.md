# DeFish

**Live app:** [leopck.github.io/de-fisheye](https://leopck.github.io/de-fisheye/)

DeFish is a browser-only, installable camera that reduces wide-angle face
stretching near the edges of iPhone, Android, and webcam frames. Camera frames,
face detection, mesh solving, rendering, and captures stay on the device. After
the first successful load reaches **Offline ready**, the app shell, Face
Landmarker and BlazeFace fallback models, and every MediaPipe WASM fallback are
available without a network.

## What is implemented

- Front-camera selection with `facingMode: user`, native-resolution preference,
  camera switching, live WebGL correction, and corrected PNG capture.
- Local MediaPipe Face Landmarker detection with 478-point temporal tracking,
  a BlazeFace compatibility fallback, and manual drag-to-mark zones.
- Optional OpenCV-compatible Brown–Conrady radial/tangential lens correction.
- A face-aware, fold-guarded mesh that uses a stereographic target around each
  face and returns smoothly to rectilinear geometry in the background.
- Optional, off-by-default face slimming using compact pose-aware cheek/jaw
  warps in the same resampling pass. It is explicitly separate from correction.
- Per-device FOV, correction, slimming, frame-fit, mirror, optical-center, and
  lens settings.
- A cache-first service worker and installable PWA manifest with iOS/Android
  icons. There are no CDN or runtime API dependencies.
- A built-in projection validation scene and before/after control.

## Run it

```sh
npm install
npm run dev
```

Open the shown localhost URL. Camera access and service workers require a secure
context; localhost counts as secure for development. For a production build:

```sh
npm run check
npm run preview
```

Deploy the contents of `dist/` to any static HTTPS host. On iPhone, open the site
in Safari and use **Add to Home Screen**. On Android, use the browser's install
prompt or **Add to Home screen**.

Pushes to `main` are tested, built, and deployed to GitHub Pages by
`.github/workflows/pages.yml`.

## Camera calibration

Browsers expose resolution, frame rate, facing mode, and device selection, but
not the camera's focal length or field of view. The default 96° diagonal FOV is
a reasonable wide-phone starting point; tune it once while comparing an edge
face to the center reference. Leave `k1…p2` at zero unless you have an OpenCV
calibration and the browser stream still contains optical lens distortion.

Use **Preserve all pixels** when black borders are acceptable. **Fill frame**
crops as needed to avoid those borders.

## Validation

```sh
npm test
npm run build
```

The test suite validates projection equations, lens-model inversion and
bijectivity, face congruence, landmark slimming direction/support/pose safety,
fold prevention, randomized group layouts, temporal tracking, camera
constraints, and offline asset completeness. See
[docs/research-and-validation.md](docs/research-and-validation.md) for the
methodology, measured result, browser smoke test, and implementation limits.

## Privacy

There is no backend, analytics, telemetry, identity recognition, or upload path.
The only external links are documentation links that open when the user chooses
them. The face model locates geometry but does not identify people. Face
slimming intentionally changes appearance, remains off by default, and should
not be described as recovering a person's original face.

Third-party licenses and the bundled model checksum are recorded in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
