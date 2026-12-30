# Plot

Plot measures canopy length, width, area, and green cover for each field plot using a drone orthomosaic and a canopy height model. Run it locally on a desktop or laptop. Processing large images uses your computer’s memory and CPU.

![Plot measuring canopy length, width, area, and green cover on field plots from the PHENOWEX drone dataset, with dashed plot boundaries, yellow canopy outlines, blue length lines, and the results table.](docs/images/plot-measurement.png)

## Map detail

Pause after zooming in to see a sharper window on compatible 8-bit RGB GeoTIFFs. The app uses the available processor and memory hints to limit the window to 1,280–2,304 pixels per side. It reads only the needed region, using a suitable overview when available. If the source blocks are too large, the overview stays visible. Zoom in further or use a tiled GeoTIFF with overviews for very large mosaics. The detail layer is for viewing only and pauses during processing.

## Run locally

[Download Plot for macOS or Windows](https://github.com/joseluislandivars/plot/releases/download/v1.2.0/plot-1.2.0.zip) and extract the ZIP. The launcher sets up Node.js 24 automatically. The first launch needs internet and may take a few minutes.

- **Windows** — Double-click **Start.cmd** in the extracted folder.
- **macOS** — In Finder, right-click the extracted folder, choose **Open in Terminal** and run the command below.

```sh
bash start.sh
```

Keep the terminal open. If your browser doesn’t open automatically, use the address next to **Ready at**. Press **Ctrl+C** to stop. Repeat the same steps to reopen the app.

Your files stay on your computer. Choose **Map style → None** to work without online basemaps.

Large mosaics without built-in previews appear in sections as they load. The map shows preview progress separately from processing. For faster loading, copy files from a network drive to local storage. The preview does not change the source files or the data used for analysis.

Measurements default to feet, square feet and acres. Choose **Units** to switch to metres, square metres and hectares. Switch at any time to update settings, results and downloads. Plot still expects projected input files and canopy heights in metres.

Downloads identify the input pair (numbered from 1), mosaic and CHM filename. A blank canopy cover value means the measurement was unavailable. A measured zero is recorded as zero.

## Example output

To reproduce this chart, upload `plots.geojson`, `mosaic.tif` and `height.tif` from [public/sample](public/sample). Choose `m · m² · ha`, then **Peanut → Measure**. The chart shows the third row of that 12-plot example. Plot R03_C04 has **7.20 m²** of canopy and **30.2%** green cover.

![Four simulated plots in row 3, with canopy length, width, area and cover. Area increases from 5.04 to 7.20 square meters.](docs/images/measurements.png)

<details>
<summary>See a measurement on the map and in the results table</summary>

![Plot sample run with plot R01_C02 selected in the table and highlighted on the map. Blue lines show canopy length.](docs/images/sample-run.png)

</details>

## How Plot measures canopy

**Local processing.** Plot measures independent plots with up to four workers, then rechecks clipped searches using the full set of first-pass results. It retains input order and retries failed jobs locally. A worker can reuse up to 16 MiB of recently read full-width Float32 height strips per model. The original raster resolution and height values are preserved.

**Boundary precision.** Plot permits a shared-edge sliver only when its area is at most 1 mm² and at most one millionth of the smaller polygon. Correct larger overlaps before measuring.

1. **Load the layers.** Choose nonoverlapping plot polygons in GeoJSON or a zipped shapefile. Add an RGB GeoTIFF and its canopy height GeoTIFF in meters. The RGB mosaic needs a projected coordinate system in meters, such as UTM. Plot aligns the boundaries and samples height on the RGB grid.
   Plot shows the boundaries and a downsampled mosaic as you load them, in either order. The height model is only needed for settings and measurements.

2. **Review the search settings.** [Custom](lib/suggest.ts) is selected by default. It samples up to 12 plot centers per pair and suggests 20% of the 90th percentile of positive heights at green pixels. With fewer than 32 valid samples it flags a 0.05 m fallback. The buffer is 20% of median plot width (up to 0.5 m). Search length covers the longest plot plus the buffer at both ends. Advanced values use plot width and pixel size. These are starting values shared across pairs. Check them against known plots. Select **Custom** again to reset edits.

   Plot preserves each plot’s interior and excludes competing search areas from the outer margin. Both fixed presets search 7 m along the plot. **Peanut** uses a 1 m buffer and a 0.05 m minimum height. **Rice** uses 0.5 m and 0.30 m.
3. **[Identify green pixels](lib/canopeo.ts).** On a 0–255 scale, Canopeo requires red/green and blue/green below 0.95 and twice green minus red and blue above 20. **Cover** is the percentage of valid pixels in the assigned search area that pass this color test.
4. **[Measure canopy](lib/measure.ts).** Apply the height threshold and retain connected groups that meet the area and interior overlap requirements. A 3 cm bridge can connect groups without adding pixels to their area. **Area** equals retained pixel count times pixel area. Length and width follow the plot axes and use geodesic distances on WGS84.

**Automatic search adjustment** is on by default. If canopy touches a search end, Plot retries that end with up to 0.15, 0.40 and 1 m of extra length, capped at 25% of the starting length per end. It protects neighboring plot boundaries and their original search areas. Competing retries share the available gap. If the canopy still reaches the limit, **May be clipped** stays visible. To keep a fixed length, turn off **Extend clipped searches automatically** under **Advanced**.

The table marks extended searches. Downloads include the search length used for each plot in `search_length_m` (`SEARCH_M` in shapefiles). A larger search can change the area used to calculate green cover.

Cover and area can change independently. Short green plants can contribute to cover while falling below the height threshold for area. Review flags for missing canopy, clipping, limited valid data, and plots outside the image.

A pixel counts as canopy only when Canopeo marks it as vegetation **and** its height is at least the minimum height. The plot interior is always kept; only the extra search ring around each plot is kept clear of neighboring plots. Length and width follow the plot axes, and the reported distances are geodesic meters on WGS84. If the canopy height model uses a different coordinate system, it is sampled onto the mosaic grid. A mosaic in geographic coordinates (degrees) is refused.

**Result flags**

| Flag | Meaning |
| --- | --- |
| **No canopy** | Nothing in the plot passed the canopy filters. |
| **May be clipped** | The canopy reaches the end of the search. |
| **Low valid data** | Less than half of the search has usable pixels. |
| **Outside the mosaic** | The search missed the image. |

Add more image pairs to compare flights. Export the selected results as CSV, Excel, GeoJSON, or a zipped shapefile. Spatial exports can include length lines.

<details>
<summary>Development and tests</summary>

Run `npm run dev` for development, `npm test` for unit tests, and `npm run lint` for lint checks. With the production server running, use `npx playwright install chromium` and `npm run test:sample` for the browser test.

</details>

[Explore all field tools](https://joseluislandivars.github.io/field-tools/)

## Credits

Developed by **Jose L. Landivar Scott**. Plot is a personal project and is not affiliated with or endorsed by Texas A&M AgriLife Research. [MIT license](LICENSE).

## Research and sources

### Papers and books

- Patrignani, A., & Ochsner, T. E. (2015). [Canopeo: A powerful new tool for measuring fractional green canopy cover](https://doi.org/10.2134/agronj15.0150). *Agronomy Journal*, 107(6), 2312–2320.

  **Canopy cover.** Plot applies Oklahoma State University’s [RGB classification](lib/canopeo.ts) to drone imagery. Plot adds its own [height and connected-area filters](lib/measure.ts) for canopy dimensions.

### Data and software

- Sajjad, N., Kamilaris, A., Pallides, A., & Padubidri, C. (2026). [UAV-LiDAR dataset for high-throughput phenotyping of triticale and durum wheat genotypes in Athalassa, Cyprus (2024–2025)](https://doi.org/10.5281/zenodo.23529043). *Zenodo*, PHENOWEX dataset, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

  **Example imagery.** The preview and walkthrough use a subset of the drone data. The video uses the original plot boundaries and a canopy height model derived from the surface and terrain models. The [12-plot sample](public/sample/) is simulated.

## How to cite

Jose L. Landivar Scott (2026). *Plot* ([v1.2.0](https://github.com/joseluislandivars/plot/releases/tag/v1.2.0)).

## Support

- **Stars:** If you find this tool useful, please click the ⭐ **Star** button at the top of this GitHub page!
