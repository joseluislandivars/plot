import { describe, expect, it } from "vitest";
import { formatCoordinates, formatFieldArea, summarizeAreas } from "@/lib/area-pill";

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

  it("formats lat, lon with 5 decimals and a dot decimal point", () => {
    expect(formatCoordinates([-62.72195, -17.65842])).toBe("-17.65842, -62.72195");
    expect(formatCoordinates([-97.69063, 27.66643])).toBe("27.66643, -97.69063");
  });
});
