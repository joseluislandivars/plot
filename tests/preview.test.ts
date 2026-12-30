import { expect, it, vi } from "vitest";
import { file } from "./athalassa";
import { openRaster, previewRgb } from "@/lib/raster";

it("uses a reduced level for the field while retaining full detail for analysis", async () => {
  const source = await openRaster(file("tests/fixtures/trial.tif"));
  const read = vi.spyOn(source.full.image, "readRasters");
  const preview = await previewRgb(source, [536771, 3888262, 536801, 3888315], 350);
  expect(preview?.height).toBe(350);
  expect(source.full.image.getHeight()).toBe(1478);
  expect(read).not.toHaveBeenCalled();
  const alpha = preview!.rgba.filter((_, i) => i % 4 === 3);
  expect(alpha).toContain(0);
  expect(alpha).toContain(255);
});
