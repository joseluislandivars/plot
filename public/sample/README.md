# Athalassa, Cyprus

The 13 March 2025 flight covers the PHENOWEX wheat and triticale trial in Athalassa. The RGB crop includes a 2 m margin. All TIFFs share a 1,616 × 2,957 pixel grid in EPSG:32636 at about 1.77 cm per pixel. RGB values were averaged from the 1.06 cm crop.

- `mosaic.tif` — RGB orthomosaic.
- `height.tif` — Canopy height in metres.
- `plots.geojson` — 80 original plot outlines converted to WGS 84 with source plot IDs and no added offsets.

Elevation layers were bilinearly resampled to the RGB crop and again for distribution. Before the final resampling, the terrain model was subtracted from the surface model, negative heights were set to zero and missing values were preserved. The JPEG-compressed TIFF in the preview checks is a re-encoding of this RGB crop. These files illustrate the workflow and provide regression inputs. Accuracy requires independent measurements.

## Source

- Sajjad, N., Kamilaris, A., Pallides, A., & Padubidri, C. (2026). [UAV-LiDAR Dataset for High-Throughput Phenotyping of Triticale and Durum Wheat Genotypes in Athalassa, Cyprus (2024–2025)](https://doi.org/10.5281/zenodo.23529043). *Zenodo*, record 23529043. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

The trial TIFF in the preview checks averages the same RGB crop to 808 × 1,478 pixels. Its alpha mask follows the source plot outlines. Internal overviews use 2× and 4× averaging.
