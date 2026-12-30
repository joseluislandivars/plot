import { expect, it } from "vitest";
import { plotLanes } from "@/lib/plot-plan";

it("keeps small runs and limited machines on one lane", () => {
  expect(plotLanes(12, 10_000, 16, 8)).toBe(1);
  expect(plotLanes(432, 10_000)).toBe(1);
  expect(plotLanes(432, 10_000, Number.NaN, 8)).toBe(1);
  expect(plotLanes(432, 10_000, 2, 8)).toBe(1);
  expect(plotLanes(432, 10_000, 16, 4)).toBe(1);
  expect(plotLanes(432, 10_000, 16, 2)).toBe(1);
});

it("caps lanes by processors, memory hints and plot window size", () => {
  expect(plotLanes(432, 10_000, 32, 8)).toBe(4);
  expect(plotLanes(432, 10_000, 8, 8)).toBe(4);
  expect(plotLanes(432, 10_000, 6, 8)).toBe(3);
  expect(plotLanes(432, 10_000, 8)).toBe(2);
  expect(plotLanes(36, 3_000_000, 8, 8)).toBe(3);
  expect(plotLanes(36, 20_000_000, 8, 8)).toBe(1);
  expect(plotLanes(20, 10_000, 32, 8)).toBe(4);
});
