import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatCoordinates, formatFieldArea, summarizeAreas, summarizeFieldArea, uniquePlotFeatures } from "@/lib/area-pill";

function cyprusPlots(): GeoJSON.Feature[] {
  const data = JSON.parse(readFileSync("public/sample/plots.geojson", "utf8")) as GeoJSON.FeatureCollection;
  return data.features;
}

const square = (west: number, south: number, size = 0.01): GeoJSON.Feature => ({
  type: "Feature",
  properties: {},
  geometry: { type: "Polygon", coordinates: [[[west, south], [west + size, south], [west + size, south + size], [west, south + size], [west, south]]] },
});

describe("boundary pill", () => {
  it("shows acres in English and hectares in Spanish and Portuguese", () => {
    expect(formatFieldArea(113, "en")).toBe("113 acres");
    expect(formatFieldArea(98.84, "es")).toBe("40 ha");
    expect(formatFieldArea(42.2, "pt")).toBe("17,1 ha");
  });

  it("keeps sub-hectare trials visible in the selected system regardless of language", () => {
    expect(formatFieldArea(0.1, "en", true)).toBe("0.04 ha");
    expect(formatFieldArea(0.1, "pt", false)).toBe("0,1 acres");
    expect(formatFieldArea(0.0001, "es", true)).toBe("<0,001 ha");
    expect(formatFieldArea(0, "en", true)).toBe("0 ha");
  });

  it("measures the boundary area and its center", () => {
    const summary = summarizeAreas([square(-97.7, 27.66)])!;
    expect(summary.center[0]).toBeCloseTo(-97.695, 5);
    expect(summary.center[1]).toBeCloseTo(27.665, 5);
    // 0.01 degree square near 27.66 N is about 1.1 km by 1.1 km, roughly 300 acres.
    expect(summary.acres).toBeGreaterThan(250);
    expect(summary.acres).toBeLessThan(350);
    const two = summarizeAreas([square(-97.7, 27.66), square(-97.68, 27.66)])!;
    expect(two.center[0]).toBeCloseTo(-97.685, 5);
    expect(summarizeAreas([])).toBeNull();
  });

  it("keeps field area the same for 1 pair and 2 pairs", () => {
    const plots = cyprusPlots();
    const outlines = plots.map((feature, index) => ({
      ...feature,
      properties: { id: String(index) },
    }));
    const pairFeatures = (pair: number) => plots.map((feature) => ({
      ...feature,
      properties: { id: pair + ":" + String(feature.properties?.plot_id) },
    }));
    const onePair = pairFeatures(0);
    const twoPairs = [...pairFeatures(0), ...pairFeatures(1)];
    const expected = summarizeAreas(outlines)!;
    const doubled = summarizeAreas(twoPairs)!;

    expect(plots).toHaveLength(80);
    expect(twoPairs).toHaveLength(160);
    expect(doubled.acres).toBeCloseTo(expected.acres * 2, 8);
    expect(uniquePlotFeatures(onePair)).toHaveLength(80);
    expect(uniquePlotFeatures(twoPairs)).toHaveLength(80);

    const one = summarizeFieldArea(outlines, onePair)!;
    const two = summarizeFieldArea(outlines, twoPairs)!;
    expect(one.acres).toBeCloseTo(expected.acres, 8);
    expect(two.acres).toBeCloseTo(expected.acres, 8);
    expect(two.acres).toBeCloseTo(one.acres, 8);
    expect(formatFieldArea(two.acres, "en", true)).toBe(formatFieldArea(one.acres, "en", true));

    const fallbackOne = summarizeFieldArea([], onePair)!;
    const fallbackTwo = summarizeFieldArea([], twoPairs)!;
    expect(fallbackOne.acres).toBeCloseTo(expected.acres, 8);
    expect(fallbackTwo.acres).toBeCloseTo(expected.acres, 8);
  });

  it("formats lat, lon with 5 decimals and a dot decimal point", () => {
    expect(formatCoordinates([-62.72195, -17.65842])).toBe("-17.65842, -62.72195");
    expect(formatCoordinates([-97.69063, 27.66643])).toBe("27.66643, -97.69063");
  });
});
