const DEFAULT_MAX_DIMENSION = 4096;
const DEFAULT_MAX_PIXELS = 12_000_000;

export function fitPhotoDimensions(
  width,
  height,
  {
    maxDimension = DEFAULT_MAX_DIMENSION,
    maxPixels = DEFAULT_MAX_PIXELS,
  } = {},
) {
  if (![width, height, maxDimension, maxPixels].every(Number.isFinite)) {
    throw new TypeError("Photo dimensions must be finite numbers.");
  }
  if (width <= 0 || height <= 0 || maxDimension <= 0 || maxPixels <= 0) {
    throw new RangeError("Photo dimensions and limits must be positive.");
  }
  const scale = Math.min(
    1,
    maxDimension / width,
    maxDimension / height,
    Math.sqrt(maxPixels / (width * height)),
  );
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
    resized: scale < 0.9999,
  };
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The browser could not decode this image."));
    image.src = url;
  });
}

export async function decodePhotoFile(
  file,
  {
    maxDimension = DEFAULT_MAX_DIMENSION,
    maxPixels = DEFAULT_MAX_PIXELS,
  } = {},
) {
  if (!(file instanceof Blob)) throw new TypeError("Expected an image file.");

  const objectUrl = URL.createObjectURL(file);
  let bitmap = null;
  try {
    const image = await loadImage(objectUrl);
    let orientedSource = image;
    let orientedWidth = image.naturalWidth;
    let orientedHeight = image.naturalHeight;

    // WebKit applies EXIF orientation when ImageBitmap is created from an
    // HTMLImageElement, but not reliably when it is created directly from a Blob.
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(image);
        orientedSource = bitmap;
        orientedWidth = bitmap.width;
        orientedHeight = bitmap.height;
      } catch {
        // The decoded HTMLImageElement remains a standards-compatible fallback.
      }
    }

    const dimensions = fitPhotoDimensions(orientedWidth, orientedHeight, {
      maxDimension,
      maxPixels,
    });
    const canvas = document.createElement("canvas");
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("A 2D image canvas is unavailable.");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.fillStyle = "#000";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(orientedSource, 0, 0, canvas.width, canvas.height);

    return {
      source: canvas,
      width: canvas.width,
      height: canvas.height,
      originalWidth: orientedWidth,
      originalHeight: orientedHeight,
      resized: dimensions.resized,
    };
  } finally {
    bitmap?.close?.();
    URL.revokeObjectURL(objectUrl);
  }
}

export async function detectPhotoFaces({
  detector,
  source,
  frame,
  enabled = true,
}) {
  if (!enabled) return [];
  return detector.detectImage(source, frame.width, frame.height);
}

export { DEFAULT_MAX_DIMENSION, DEFAULT_MAX_PIXELS };
