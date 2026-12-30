import { expect, it } from "vitest";
import { file } from "./athalassa";
import { PEANUT_PARAMS } from "@/lib/measure";
import { runMeasurement } from "@/lib/run";

async function input() {
  const data = JSON.parse(await file("public/sample/plots.geojson").text());
  const rgb = file("public/sample/mosaic.tif"), chm = file("public/sample/height.tif");
  const run = (features: typeof data.features, autoExtend = false, minHeightM = 0.05) => runMeasurement({
    boundaryName: "plots.geojson",
    boundary: new TextEncoder().encode(JSON.stringify({ ...data, features })).buffer,
    fieldName: "Athalassa", idField: "plot_id", params: { ...PEANUT_PARAMS, minHeightM, searchLengthM: 4 },
    pairs: [{ name: rgb.name, rgb, chm }], autoExtend,
  }, () => {});
  return { run, features: data.features };
}

it("preserves plot identity and measured areas when source order changes", async () => {
  const { run, features } = await input();
  const { plots } = await run(features);
  expect(plots).toHaveLength(80);
  expect(plots.some(p => Number(p.areaM2) > 0)).toBe(true);
  const reverse = await run([...features].reverse());
  for (const [i, plot] of plots.entries()) {
    expect(plot.id).toBe(String(features[i].properties.plot_id));
    expect(plot.chm).toBe("height.tif");
    expect(plot.searchLengthM).toBe(4);
    if (plot.coverPct !== null) {
      expect(plot.coverPct).toBeGreaterThanOrEqual(0);
      expect(plot.coverPct).toBeLessThanOrEqual(100);
    }
    const match = reverse.plots.find(p => p.id === plot.id);
    expect(match?.areaM2).toBe(plot.areaM2);
    expect(match?.flags).toEqual(plot.flags);
  }
}, 60000);

it("only extends clipped searches and never shrinks a search", async () => {
  const { run, features } = await input();
  const group = features.slice(0, 8);
  const fixed = await run(group);
  const extended = await run(group, true);
  for (const [i, p] of extended.plots.entries()) {
    expect(p.searchLengthM).toBeGreaterThanOrEqual(fixed.plots[i].searchLengthM);
    if (!fixed.plots[i].flags.length) expect(p.areaM2).toBe(fixed.plots[i].areaM2);
  }
}, 30000);

it("rejects duplicated plot interiors even when the identifiers differ", async () => {
  const { run, features: [a, b] } = await input();
  await expect(run([a, { ...b, geometry: a.geometry }])).rejects.toThrow(/overlap/);
});
