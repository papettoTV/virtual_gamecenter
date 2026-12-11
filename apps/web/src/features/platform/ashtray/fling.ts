export type Point = { x: number; y: number };
export type FlingSample = Point & { time: number };

export const FLING_SAMPLE_MS = 100;

export function flingDirection(origin: FlingSample, recent: FlingSample[], release: FlingSample): Point | null {
  if (Math.hypot(release.x - origin.x, release.y - origin.y) < 24) return null;
  const sample = recent.find(point => release.time - point.time <= FLING_SAMPLE_MS);
  if (!sample) return null;
  const x = release.x - sample.x;
  const y = release.y - sample.y;
  const distance = Math.hypot(x, y);
  if (distance < 8 || distance / Math.max(16, release.time - sample.time) < .38) return null;
  return { x: x / distance, y: y / distance };
}

export function flingExit(position: Point, direction: Point, viewport: { width: number; height: number }): Point {
  const padding = 32;
  const horizontal = direction.x === 0 ? Infinity
    : ((direction.x > 0 ? viewport.width + padding : -padding) - position.x) / direction.x;
  const vertical = direction.y === 0 ? Infinity
    : ((direction.y > 0 ? viewport.height + padding : -padding) - position.y) / direction.y;
  const distance = Math.max(0, Math.min(horizontal, vertical));
  return { x: position.x + direction.x * distance, y: position.y + direction.y * distance };
}
