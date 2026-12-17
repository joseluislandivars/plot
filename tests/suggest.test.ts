import { expect, it } from "vitest";
import { geomFromRings } from "@/lib/geometry";
import { assertParams } from "@/lib/measure";
import { suggestSettings } from "@/lib/suggest";

const rect = (w: number, h: number) => geomFromRings([[[0, 0], [w, 0], [w, h], [0, h], [0, 0]]]);

it("fits the longest plot in either orientation and scales margins by median width", () => {
  const { params, heightEstimated } = suggestSettings([rect(4, 2), rect(1, 8), rect(4, 1)], Array(50).fill(0.6), 0.05, 0.0025);
  expect(heightEstimated).toBe(true);
  expect(params).toEqual({ minHeightM: 0.12, searchLengthM: 8.4, bufferM: 0.2, seedInsetM: 0.05,
    bridgeRadiusM: 0.03, minComponentM2: 0.01 });
  assertParams(params);
});

it("rejects nodata, negative heights and isolated spikes, and bounds the bridge on fine grids", () => {
  const heights = [...Array(100).fill(0.04), 1000, -1, 0, NaN, Infinity];
  const { params } = suggestSettings([rect(0.5, 3)], heights, 0.001, 1e-6);
  expect(params.minHeightM).toBe(0.008);
  expect(params.bridgeRadiusM).toBe(0.01);
  expect(params.seedInsetM).toBe(0.025);
  assertParams(params);
});

it("marks the fallback when too few heights are available and adapts to coarse pixels", () => {
  const { params, heightEstimated } = suggestSettings([rect(6, 10)], [0, -3, NaN, 42], 0.1, 0.01);
  expect(heightEstimated).toBe(false);
  expect(params.minHeightM).toBe(0.05);
  expect(params.minComponentM2).toBe(0.04);
  expect(params.bufferM).toBe(0.5);
  assertParams(params);
});
