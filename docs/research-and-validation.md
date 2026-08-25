# Research basis and validation

## Problem definition

Two different effects are often called “fisheye”:

1. **Optical lens distortion** bends the ideal camera projection. A calibrated
   radial/tangential model can invert it.
2. **Wide-angle perspective distortion** remains even with a perfect rectilinear
   lens. A face close to the frame edge covers a locally anisotropic part of the
   perspective image plane and appears radially stretched.

Applying only a normal OpenCV undistortion to the second effect is therefore not
enough. Applying stereographic projection everywhere protects local shape but
bends architectural lines. The implemented solution separates these concerns.

## Sources used

- Shih, Lai, and Liang, [*Distortion-Free Wide-Angle Portraits on Camera
  Phones*](https://people.csail.mit.edu/yichangshih/wide_angle_portrait/), ACM
  TOG / SIGGRAPH 2019. The implementation uses their perspective-to-
  stereographic radial mapping (paper equations 1–2), local face targets, and
  content-aware mesh principle.
- Lai et al., [*Correcting Face Distortion in Wide-Angle
  Videos*](https://arxiv.org/abs/2111.09950), IEEE TIP 2021. This motivates the
  temporal displacement prior and the need to protect background structure.
- OpenCV, [Camera Calibration and 3D
  Reconstruction](https://docs.opencv.org/4.x/d9/d0c/group__calib3d.html) and
  [Fisheye camera model](https://docs.opencv.org/4.x/db/d58/group__calib3d__fisheye.html).
  The optional lens stage implements the Brown–Conrady radial/tangential model,
  Newton inversion, and a sampled bijectivity check.
- Google MediaPipe, [Face detection for
  Web](https://developers.google.com/edge/mediapipe/solutions/vision/face_detector/web_js)
  and the [BlazeFace short-range model
  card](https://storage.googleapis.com/mediapipe-assets/MediaPipe%20BlazeFace%20Model%20Card%20(Short%20Range).pdf).
  The 224 KB detector is specifically intended for front-facing phone images.
- W3C, [Media Capture and
  Streams](https://www.w3.org/TR/mediacapture-streams/), for browser camera
  constraints and their limitations.
- MDN, [Offline and background operation for
  PWAs](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Offline_and_background_operation),
  for the service-worker cache design.

## Implemented warp

For each decoded frame:

1. Convert each source grid vertex through the optional calibrated lens inverse.
2. Map the rectified vertex from perspective radius `r_p` to stereographic
   radius `r_u` using the SIGGRAPH 2019 equations.
3. Fit one similarity transform per detected face from its stereographic sample
   ring back to its original center and overall scale. This changes anisotropy
   without making the face jump or globally resize.
4. Solve a symmetric positive-definite quadratic mesh objective for horizontal
   and vertical displacement. It combines face targets, background identity,
   fixed boundary, first-difference smoothness, second-difference bending, and a
   causal temporal prior.
5. Limit extreme displacement and line-search toward identity until every mesh
   triangle retains at least 12% of its pre-warp signed area.
6. Render the source texture through the resulting mesh in one WebGL pass.

Face detections are exponentially smoothed and held briefly across missed frames
to reduce live jitter. Detection is rate-limited independently of rendering.

## How this differs from the papers

This is a practical real-time browser adaptation, not a bit-exact reproduction:

- BlazeFace rectangles plus softened ellipses replace the 2019 paper's full
  portrait segmentation masks.
- Per-face Procrustes alignment is computed directly instead of jointly solving
  the paper's face similarity latent variables.
- Identity and bending energies protect background lines; the 2021 video's
  explicit line detector and non-causal multi-frame volume optimization are not
  included.
- Live processing uses a causal prior, so it cannot use future video frames.

These differences are exposed here because the peer-reviewed user-study numbers
belong to the papers, not automatically to this implementation.

## Automated validation — 2026-08-25

`npm run check` passes 20 tests and a production build verification:

- The optical center and the paper's normalization boundary are invariant to
  floating-point tolerance.
- A synthetic circular patch on the viewing sphere at the image edge measures
  aspect ratio **1.2608** in perspective input and **1.0296** after the local
  mesh: **88.6% of excess anisotropy removed**.
- Brown–Conrady distort/undistort round trips remain below `1e-8` normalized
  error for a grid under a realistic five-coefficient profile.
- A deliberately folding lens profile is rejected by its sampled Jacobian
  determinant before a mesh is built.
- 60 deterministic randomized trials span 1–7 overlapping faces, 70–120° FOV,
  and 0–125% correction. Every output remains finite and at or above the 12%
  signed-area safety floor.
- The temporal face tracker reduces the test signal's total position variation
  by more than 70% and bridges a 200 ms detector dropout.
- The production verifier confirms one JavaScript bundle, one stylesheet, the
  model, all SIMD/non-SIMD WASM fallbacks, service worker, manifest, and icons.

## Browser validation — Chrome headless

`node scripts/browser-smoke.mjs http://127.0.0.1:4173/` validates the production
build through the Chrome DevTools Protocol:

- MediaPipe model ready, 1280×720 WebGL canvas, three demo face zones, valid mesh
  with 73% minimum cell area, and working before/after control.
- No runtime console exceptions or error log entries.
- No unnamed buttons, checkboxes, sliders, or comboboxes in the accessibility
  tree.
- 390×844 mobile viewport has exactly 390 px document width with the camera and
  controls visible.
- Both correction ranges produce distinct WebGL frames, an asymmetric upload
  preserves all four visual quadrants, and WebKit's orientation-6 JPEG fixture
  is decoded from its raw 8×16 storage as a correctly oriented 16×8 frame.
- MediaPipe's official portrait fixture produces one automatic face zone and a
  validated correction mesh through the same file-input path used on phones.
- The service worker controls the page and contains 15 current app/model/WASM
  entries. With Chrome networking disabled and normal browser cache bypassed, a
  reload still reaches **Face model ready**, **Mesh validated**, and the rendered
  demo entirely through the service worker.

The automated browser run intentionally does not grant access to the user's
physical camera. Camera selection and constraints are unit-tested; a real-device
camera check still requires the user to tap **Start front camera** and grant the
browser's permission on that iPhone or Android device.

## Mobile Safari compatibility

Uploaded files are decoded through an `HTMLImageElement` before being copied to
an ordinary canvas. This avoids WebKit's open
[`createImageBitmap(Blob)` EXIF-orientation bug](https://bugs.webkit.org/show_bug.cgi?id=237895).
It also avoids passing an `ImageBitmap` into the WebGL texture upload, because
the [WebGL specification](https://registry.khronos.org/webgl/specs/latest/1.0/#PIXEL_STORAGE_PARAMETERS)
requires `UNPACK_FLIP_Y_WEBGL` to be ignored for that source type.

Static photos now wait for the local face model even when an image is selected
before the slower iPhone WASM initialization completes. Static textures are
uploaded once rather than on every range event, and profile persistence occurs
when a drag finishes rather than synchronously for every intermediate value.
Photos larger than the device-safe 4096 px / 12 MP working bound are scaled with
their aspect ratio intact.

`npm run smoke:safari` runs the same orientation and range assertions through
Apple Safari WebDriver when **Allow remote automation** is enabled in Safari's
Developer settings. That local security setting is intentionally not changed by
the project or its tests.

## Limits and honest expectations

- A single 2D frame cannot recover a person's ground-truth 3D face, restore
  occluded details, or undo perspective caused by the phone being physically too
  close. This corrects a projection model; it does not reconstruct identity.
- Browser camera APIs do not report focal length, optical center, or distortion
  coefficients. FOV must be tuned or supplied from calibration.
- Many phones already apply private ISP lens correction. Applying guessed radial
  coefficients again can make an image worse, so lens coefficients default to
  zero and unsafe profiles are rejected.
- Face detection degrades with very small, occluded, dark, or highly rotated
  faces. Manual face zones are the deterministic fallback.
- Local transition zones can still bend a background line that crosses directly
  behind a face. Lower correction strength or mark a tighter face box in that
  case.
- “Preserve all pixels” can introduce black borders for a non-neutral calibrated
  lens profile; “Fill frame” trades those borders for cropping.
