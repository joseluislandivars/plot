import { expect, it } from "vitest";
import JSZip from "jszip";
import { csvText, geojsonText, shapefileZip, xlsxBlob, type TableRow } from "@/lib/export";
import { crsFromParts } from "@/lib/crs";
import { factor, inputText } from "@/lib/units";

it("converts length, width, area and extended searches, preserving geometry and cover", async () => {
  const row: TableRow = {
    plot_id: "A", row: 1, col: 2, field: "", mosaic: "", pair: 1, chm: "", flags: "", extra: {},
    area_m2: 0.3048 ** 2, canopy_cover_pct: 55, plot_length_m: 0.6096,
    plot_width_m: 0.3048, search_length_m: 0.9144,
    plot: { type: "Polygon", coordinates: [[[0,0],[1,0],[1,1],[0,0]]] }, lengthLine: [[0,0],[0,1]],
  };
  const crs = crsFromParts(32615, null);
  const before = csvText([row]);
  const csv = csvText([row], "ft");
  expect(csv).toContain("area_ft2,canopy_cover_pct,plot_length_ft,plot_width_ft,flags,search_length_ft");
  expect(csv).toContain("1.0000,55.0000,2.0000,1.0000,,3.000");
  const features = JSON.parse(geojsonText([row], crs, true, "ft")).features;
  expect(features).toHaveLength(2);
  for (const f of features) {
    expect(f.properties.area_ft2).toBeCloseTo(1);
    expect(f.properties.plot_length_ft).toBeCloseTo(2);
    expect(f.properties.search_length_ft).toBeCloseTo(3);
    expect(f.properties.canopy_cover_pct).toBe(55);
  }
  expect(features[1].geometry.coordinates).toEqual(row.lengthLine);
  const book = await JSZip.loadAsync(await (await xlsxBlob([row], "ft")).arrayBuffer());
  expect(await book.file("xl/worksheets/sheet1.xml")!.async("string")).toContain("area_ft2");
  const shapes = await JSZip.loadAsync(await (await shapefileZip([row], crs, true, "ft")).arrayBuffer());
  for (const file of ["plots.dbf", "plots_len.dbf"]) {
    const text = await shapes.file(file)!.async("string");
    for (const key of ["AREA_FT2", "LENGTH_FT", "WIDTH_FT", "SEARCH_FT", "3.000"]) expect(text).toContain(key);
  }
  expect(inputText(row.area_m2!, factor("ft", true))).toBe("1");
  expect(csvText([row])).toBe(before);
});
