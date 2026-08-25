import test from "node:test";
import assert from "node:assert/strict";
import {
  detectPhotoFaces,
  fitPhotoDimensions,
} from "../src/photo-pipeline.js";

test("photo fitting preserves ordinary iPhone resolution and aspect ratio", () => {
  assert.deepEqual(fitPhotoDimensions(4000, 3000), {
    width: 4000,
    height: 3000,
    scale: 1,
    resized: false,
  });
});

test("photo fitting bounds 48 MP sources for mobile WebGL without rotating them", () => {
  const landscape = fitPhotoDimensions(8064, 6048);
  const portrait = fitPhotoDimensions(6048, 8064);

  assert.ok(landscape.width <= 4096);
  assert.ok(landscape.width * landscape.height <= 12_010_000);
  assert.ok(Math.abs(landscape.width / landscape.height - 4 / 3) < 0.001);
  assert.equal(portrait.width, landscape.height);
  assert.equal(portrait.height, landscape.width);
  assert.ok(portrait.height > portrait.width);
});

test("photo fitting rejects invalid dimensions", () => {
  assert.throws(() => fitPhotoDimensions(0, 100), /positive/);
  assert.throws(() => fitPhotoDimensions(Number.NaN, 100), /finite/);
});

test("photo detection waits for a detector that is still loading", async () => {
  let releaseDetector;
  let called = false;
  const detectorGate = new Promise((resolve) => {
    releaseDetector = resolve;
  });
  const expected = [{ x: 0.2, y: 0.2, width: 0.3, height: 0.3 }];
  const detector = {
    async detectImage(source, width, height) {
      called = true;
      assert.equal(source, "photo-source");
      assert.equal(width, 1200);
      assert.equal(height, 1600);
      await detectorGate;
      return expected;
    },
  };

  const pending = detectPhotoFaces({
    detector,
    source: "photo-source",
    frame: { width: 1200, height: 1600 },
  });
  await Promise.resolve();
  assert.equal(called, true);
  releaseDetector();
  assert.equal(await pending, expected);
});

test("disabled automatic detection does not invoke the detector", async () => {
  const detector = {
    detectImage() {
      throw new Error("must not run");
    },
  };
  assert.deepEqual(
    await detectPhotoFaces({
      detector,
      source: "photo-source",
      frame: { width: 100, height: 100 },
      enabled: false,
    }),
    [],
  );
});
