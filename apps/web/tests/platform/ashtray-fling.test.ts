import { expect, it } from "vitest";
import { flingDirection, flingExit } from "../../src/features/platform/ashtray/fling";

const start = { x: 20, y: 40, time: 0 };

it("does not throw on a tap, short motion, or slow drag", () => {
  expect(flingDirection(start, [start], { ...start, time: 30 })).toBeNull();
  expect(flingDirection(start, [start], { x: 31, y: 42, time: 20 })).toBeNull();
  expect(flingDirection(start, [{ x: 154, y: 40, time: 600 }], { x: 172, y: 40, time: 680 })).toBeNull();
});

it("does not use momentum from before a pause", () => {
  expect(flingDirection(start, [start, { x: 112, y: 40, time: 40 }], { x: 112, y: 40, time: 180 })).toBeNull();
});

it("throws in the most recent direction rather than toward the drag endpoint from the origin", () => {
  const recent = [{ x: 110, y: 35, time: 140 }];
  expect(flingDirection(start, recent, { x: 74, y: 35, time: 175 })).toEqual({ x: -1, y: 0 });
});

it("projects beyond the first viewport edge in the throw direction", () => {
  const viewport = { width: 390, height: 844 };
  expect(flingExit({ x: 120, y: 80 }, { x: 1, y: 0 }, viewport)).toEqual({ x: 422, y: 80 });
  expect(flingExit({ x: 120, y: 80 }, { x: 0, y: -1 }, viewport)).toEqual({ x: 120, y: -32 });
  const diagonal = flingExit({ x: 200, y: 80 }, { x: Math.SQRT1_2, y: -Math.SQRT1_2 }, viewport);
  expect(diagonal.x).toBeCloseTo(312);
  expect(diagonal.y).toBeCloseTo(-32);
});
