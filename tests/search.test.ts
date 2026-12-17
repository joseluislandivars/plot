import { expect, it } from "vitest";
import { axisOf, extentRect } from "@/lib/axis";
import { bboxOf, intersectionArea, unionGeoms, type Position } from "@/lib/geometry";
import { extendSearch, searchLimits } from "@/lib/search";

function oriented(center: Position, angle: number, halfLength: number) {
  const x = Math.cos(angle);
  const y = Math.sin(angle);
  return extentRect(center, { u: [x, y], v: [-y, x] }, -halfLength, halfLength, -0.5, 0.5);
}

it("stops a rotated extension before an oblique neighbor, even with a shortened neighbor search", () => {
  const angle = Math.PI / 4;
  const other: Position = [4.8 * Math.cos(angle), 4.8 * Math.sin(angle)];
  const first = oriented([0, 0], angle, 2);
  const second = oriented(other, angle + 0.18, 2.2);
  const shortened = oriented(other, angle + 0.18, 1);
  const axis = axisOf(first);
  const limits = searchLimits(0, [first, shortened], [first, second],
    [bboxOf(first), bboxOf(unionGeoms([second, shortened]))], axis, new Map(), 0.01);
  expect(limits.right).toBeGreaterThan(0);
  expect(limits.right).toBeLessThan(0.6);
  expect(intersectionArea(extendSearch(first, axis, limits), second)).toBe(0);
});

it("does not reach through a neighboring search that already meets the clipped end", () => {
  const searches = [oriented([0, 0], 0, 2), oriented([4, 0], 0, 2)];
  const limits = searchLimits(0, searches, searches, searches.map(bboxOf), axisOf(searches[0]), new Map(), 0.01);
  expect(limits.right).toBe(0);
  expect(limits.left).toBe(1);
});
