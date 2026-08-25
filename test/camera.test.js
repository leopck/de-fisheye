import test from "node:test";
import assert from "node:assert/strict";
import { buildCameraConstraints } from "../src/camera.js";

test("default camera constraints prefer a native front-facing stream without audio", () => {
  const constraints = buildCameraConstraints();
  assert.equal(constraints.audio, false);
  assert.deepEqual(constraints.video.facingMode, { ideal: "user" });
  assert.deepEqual(constraints.video.resizeMode, { ideal: "none" });
  assert.equal(constraints.video.width.ideal, 1920);
});

test("an explicit browser-selected device replaces facingMode", () => {
  const constraints = buildCameraConstraints("device-123");
  assert.deepEqual(constraints.video.deviceId, { exact: "device-123" });
  assert.equal("facingMode" in constraints.video, false);
});
