import { clamp } from "./math/projection.js";

export function intersectionOverUnion(first, second) {
  const left = Math.max(first.x, second.x);
  const top = Math.max(first.y, second.y);
  const right = Math.min(first.x + first.width, second.x + second.width);
  const bottom = Math.min(first.y + first.height, second.y + second.height);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  const union = first.width * first.height + second.width * second.height - intersection;
  return union > 0 ? intersection / union : 0;
}

function centerDistance(first, second) {
  return Math.hypot(
    first.x + first.width / 2 - (second.x + second.width / 2),
    first.y + first.height / 2 - (second.y + second.height / 2),
  );
}

function smoothPoints(previous, next, blend) {
  if (!Array.isArray(next)) return undefined;
  if (!Array.isArray(previous) || previous.length !== next.length || blend >= 1) {
    return next.map((point) => ({ ...point }));
  }
  return next.map((point, index) => {
    const prior = previous[index];
    const output = { ...point };
    for (const key of ["x", "y", "z"]) {
      if (Number.isFinite(point[key]) && Number.isFinite(prior?.[key])) {
        output[key] = prior[key] + (point[key] - prior[key]) * blend;
      }
    }
    return output;
  });
}

export class FaceTracker {
  constructor({ timeConstantMs = 105, holdMs = 520 } = {}) {
    this.timeConstantMs = timeConstantMs;
    this.holdMs = holdMs;
    this.tracks = [];
    this.nextId = 1;
    this.lastTimestamp = null;
  }

  update(detections, timestampMs) {
    const delta = this.lastTimestamp == null
      ? this.timeConstantMs
      : clamp(timestampMs - this.lastTimestamp, 1, 1000);
    const alpha = 1 - Math.exp(-delta / this.timeConstantMs);
    this.lastTimestamp = timestampMs;

    const unmatched = new Set(this.tracks.map((track) => track.id));
    const assignments = [];
    for (const detection of detections) {
      let best = null;
      let bestScore = -Infinity;
      for (const track of this.tracks) {
        if (!unmatched.has(track.id)) continue;
        const overlap = intersectionOverUnion(track, detection);
        const distance = centerDistance(track, detection);
        const score = overlap * 2 - distance;
        if ((overlap >= 0.12 || distance <= 0.16) && score > bestScore) {
          best = track;
          bestScore = score;
        }
      }
      if (best) {
        unmatched.delete(best.id);
        assignments.push({ track: best, detection });
      } else {
        const track = {
          ...detection,
          id: this.nextId,
          lastSeen: timestampMs,
        };
        this.nextId += 1;
        this.tracks.push(track);
        assignments.push({ track, detection, fresh: true });
      }
    }

    for (const { track, detection, fresh } of assignments) {
      const blend = fresh ? 1 : alpha;
      for (const key of ["x", "y", "width", "height", "confidence"]) {
        track[key] += (detection[key] - track[key]) * blend;
      }
      track.keypoints = smoothPoints(track.keypoints, detection.keypoints, blend);
      track.landmarks = smoothPoints(track.landmarks, detection.landmarks, blend);
      track.lastSeen = timestampMs;
    }

    this.tracks = this.tracks.filter(
      (track) => timestampMs - track.lastSeen <= this.holdMs,
    );
    return this.current(timestampMs);
  }

  current(timestampMs = this.lastTimestamp ?? 0) {
    return this.tracks.map((track) => {
      const age = timestampMs - track.lastSeen;
      const fade = clamp(1 - age / this.holdMs, 0, 1);
      return { ...track, confidence: track.confidence * fade };
    });
  }

  reset() {
    this.tracks = [];
    this.lastTimestamp = null;
  }
}
