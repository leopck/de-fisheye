function roundedRect(context, x, y, width, height, radius) {
  context.beginPath();
  context.roundRect(x, y, width, height, radius);
  context.fill();
}

function drawFace(context, centerX, centerY, radius, radialScale, angle, tone) {
  context.save();
  context.translate(centerX, centerY);
  context.rotate(angle);
  context.scale(radialScale, 1);
  context.rotate(-angle);
  context.fillStyle = "rgba(8, 13, 18, 0.2)";
  context.beginPath();
  context.arc(9, 11, radius * 1.04, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = tone;
  context.beginPath();
  context.arc(0, 0, radius, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "#161b21";
  context.beginPath();
  context.arc(-radius * 0.33, -radius * 0.12, radius * 0.075, 0, Math.PI * 2);
  context.arc(radius * 0.33, -radius * 0.12, radius * 0.075, 0, Math.PI * 2);
  context.fill();
  context.strokeStyle = "#6f433b";
  context.lineWidth = radius * 0.055;
  context.lineCap = "round";
  context.beginPath();
  context.arc(0, radius * 0.08, radius * 0.33, 0.2, Math.PI - 0.2);
  context.stroke();
  context.restore();
}

export function createProjectionDemo(width = 1280, height = 720) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, "#243345");
  gradient.addColorStop(0.5, "#101921");
  gradient.addColorStop(1, "#2b3440");
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);

  context.strokeStyle = "rgba(196, 225, 224, 0.12)";
  context.lineWidth = 2;
  for (let x = 0; x <= width; x += 80) {
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, height);
    context.stroke();
  }
  for (let y = 0; y <= height; y += 80) {
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(width, y);
    context.stroke();
  }

  context.fillStyle = "rgba(8, 14, 20, 0.72)";
  roundedRect(context, 410, 170, 460, 76, 22);
  context.fillStyle = "#f3f8f6";
  context.font = "600 25px system-ui, sans-serif";
  context.textAlign = "center";
  context.fillText("Projection validation scene", width / 2, 202);
  context.fillStyle = "#9eb0b5";
  context.font = "16px system-ui, sans-serif";
  context.fillText("edge faces begin radially stretched", width / 2, 228);

  const faces = [
    { centerX: 170, centerY: 410, radius: 103, scale: 1.38, tone: "#d99e7f" },
    { centerX: 640, centerY: 395, radius: 108, scale: 1, tone: "#b87960" },
    { centerX: 1110, centerY: 410, radius: 103, scale: 1.38, tone: "#e4b28e" },
  ];
  for (const face of faces) {
    const angle = Math.atan2(face.centerY - height / 2, face.centerX - width / 2);
    drawFace(
      context,
      face.centerX,
      face.centerY,
      face.radius,
      face.scale,
      angle,
      face.tone,
    );
  }

  context.fillStyle = "rgba(245, 249, 248, 0.74)";
  context.font = "15px system-ui, sans-serif";
  context.fillText("edge", 170, 584);
  context.fillText("center reference", 640, 584);
  context.fillText("edge", 1110, 584);

  return {
    canvas,
    faces: faces.map((face, index) => ({
      id: `demo-${index}`,
      x: (face.centerX - face.radius * face.scale) / width,
      y: (face.centerY - face.radius) / height,
      width: (face.radius * 2 * face.scale) / width,
      height: (face.radius * 2) / height,
      confidence: 1,
      manual: true,
    })),
  };
}
