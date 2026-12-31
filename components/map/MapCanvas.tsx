"use client";
import { watchDetail } from "@/lib/detail";

import * as maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { useT } from "@/components/locale";
import { BASEMAPS, type BasemapId } from "@/components/map/basemaps";
import { DEFAULT_MAX_ZOOM, rasterMaxZoom, rasterPastNative, rasterPixelScale } from "@/lib/map-zoom";
import "maplibre-gl/dist/maplibre-gl.css";

maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");

export type MapImage = {
  complete?: boolean;
  url: string;
  coordinates: [[number, number], [number, number], [number, number], [number, number]];
  width: number;
  height: number;
};

type Props = {
  metric: boolean;
  basemap: BasemapId;
  plots: GeoJSON.FeatureCollection | null;
  canopy: GeoJSON.FeatureCollection | null;
  lines: GeoJSON.FeatureCollection | null;
  detailFile: File | null;
  image: MapImage | null;
  fitKey: string;
  zoom: { dir: 1 | -1; n: number } | null;
  onSelect: (id: string) => void;
};

const empty = (): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features: [] });

// Reserve space for the controls and the results sheet, including on phones.
function fieldPadding() {
  const wide = window.innerWidth >= 768;
  const sheet = document.querySelector(".sheet-frame")?.getBoundingClientRect();
  const chrome = document.querySelector(".map-chrome")?.getBoundingClientRect();
  return {
    left: 24,
    top: Math.min((chrome?.bottom ?? 100) + 12, window.innerHeight * 0.32),
    right: wide && sheet ? window.innerWidth - sheet.left + 24 : 24,
    bottom: !wide && sheet ? window.innerHeight - sheet.top + 10 : 32,
  };
}

export function MapCanvas({ detailFile, metric, basemap, plots, canopy, lines, image, fitKey, zoom, onSelect }: Props) {
  const t = useT();
  const node = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const scaleRef = useRef<maplibregl.ScaleControl | null>(null);
  const metricRef = useRef(metric);
  // Keep the latest unit available to the map setup effect without updating a ref during render.
  useEffect(() => { metricRef.current = metric; }, [metric]);
  const dataRef = useRef({ plots, canopy, lines, image });
  useEffect(() => { scaleRef.current?.setUnit(metric ? "metric" : "imperial"); }, [metric]);
  const geoRef = useRef({ plots, canopy, lines });
  const selectRef = useRef(onSelect);
  const fitted = useRef("");
  const appliedBasemap = useRef(basemap);
  const [noMap, setNoMap] = useState(false);

  useEffect(() => {
    dataRef.current = { plots, canopy, lines, image };
  }, [plots, canopy, lines, image]);

  useEffect(() => {
    selectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    if (!node.current || mapRef.current) return;
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: node.current,
        style: BASEMAPS[basemap],
        center: [0, 20],
        zoom: 1.6,
        attributionControl: { compact: true },
      });
    } catch {
      // A browser without WebGL can still measure and export files.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNoMap(true);
      return;
    }
    const scale = new maplibregl.ScaleControl({ maxWidth: 120, unit: metricRef.current ? "metric" : "imperial" });
    scaleRef.current = scale;
    map.addControl(scale, "bottom-left");
    map.on("click", "plots-fill", (event) => {
      const id = event.features?.[0]?.properties?.id;
      if (id != null) selectRef.current(String(id));
    });
    map.on("mouseenter", "plots-fill", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "plots-fill", () => {
      map.getCanvas().style.cursor = "";
    });
    map.on("style.load", () => {
      applyData(map, dataRef.current);
      syncRasterZoom(map, dataRef.current.image);
    });
    const syncZoom = () => syncRasterZoom(map, dataRef.current.image);
    map.on("zoom", syncZoom);
    map.on("idle", syncZoom);
    // Set compact mode before style data arrives so MapLibre leaves the details closed.
    const credits = map.getContainer().querySelector<HTMLDetailsElement>(".maplibregl-ctrl-attrib");
    if (credits) {
      credits.classList.add("maplibregl-compact");
      credits.classList.remove("maplibregl-compact-show");
      credits.open = false;
    }
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
    // The map is created once. Basemap changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const creditsLabel = t("Map credits");
  useEffect(() => {
    const button = mapRef.current?.getContainer().querySelector(".maplibregl-ctrl-attrib-button");
    button?.setAttribute("aria-label", creditsLabel);
    button?.setAttribute("title", creditsLabel);
  }, [creditsLabel]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (appliedBasemap.current === basemap) return;
    appliedBasemap.current = basemap;
    map.setStyle(BASEMAPS[basemap], { diff: false });
  }, [basemap]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      if (!fitKey) fitted.current = "";
      if (!map.getSource("plots")) {
        applyData(map, { plots, canopy, lines, image });
        geoRef.current = { plots, canopy, lines };
      }
      else {
        const previous = geoRef.current;
        if (previous.plots !== plots || previous.canopy !== canopy || previous.lines !== lines) {
          (map.getSource("plots") as maplibregl.GeoJSONSource).setData(plots ?? empty());
          (map.getSource("canopy") as maplibregl.GeoJSONSource).setData(canopy ?? empty());
          (map.getSource("lines") as maplibregl.GeoJSONSource).setData(lines ?? empty());
          geoRef.current = { plots, canopy, lines };
        }
        syncImage(map, image);
      }
      syncRasterZoom(map, image);
      if (!fitKey || fitted.current === fitKey) return;
      const bounds = boundsOf(plots, image);
      if (!bounds) return;
      fitted.current = fitKey;
      map.fitBounds(bounds, {
        padding: fieldPadding(),
        duration: 500,
        maxZoom: 21,
      });
    };
    if (map.getSource("plots")) run();
    else map.once("style.load", run);
    return () => {
      cancelled = true;
      map.off("style.load", run);
    };
  }, [plots, canopy, lines, image, fitKey]);

  useEffect(() => {
    if (!zoom || !mapRef.current) return;
    mapRef.current.zoomTo(mapRef.current.getZoom() + zoom.dir, { duration: 200 });
  }, [zoom]);

  useEffect(() => {
    const map = mapRef.current;
    if (map && image && detailFile) return watchDetail(map, detailFile, image.coordinates, "ortho");
  }, [image, detailFile]);

  if (noMap) return <div className="map-root absolute inset-0 flex items-center px-6 pb-[50dvh] text-sm text-muted md:pr-[500px] md:pb-0">{t("Map unavailable. Measurements and downloads still work.")}</div>;
  return <div ref={node} className="map-root" style={{ position: "absolute", inset: 0 }} data-sheet="open" />;
}

function applyData(
  map: maplibregl.Map,
  data: { plots: GeoJSON.FeatureCollection | null; canopy: GeoJSON.FeatureCollection | null; lines: GeoJSON.FeatureCollection | null; image: MapImage | null },
) {
  if (!map.getSource("plots")) {
    map.addSource("plots", { type: "geojson", data: data.plots ?? empty() });
    map.addSource("canopy", { type: "geojson", data: data.canopy ?? empty() });
    map.addSource("lines", { type: "geojson", data: data.lines ?? empty() });
    map.addLayer({
      id: "canopy-fill",
      type: "fill",
      source: "canopy",
      paint: { "fill-color": "#f5c542", "fill-opacity": 0.28 },
      });
    map.addLayer({
      id: "canopy-line",
      type: "line",
      source: "canopy",
      paint: { "line-color": "#c8960a", "line-width": 1.5 },
      });
    map.addLayer({
      id: "plots-fill",
      type: "fill",
      source: "plots",
      paint: { "fill-color": "#ffffff", "fill-opacity": 0.04 },
      });
    map.addLayer({
      id: "plots-line",
      type: "line",
      source: "plots",
      paint: {
        "line-color": ["case", ["==", ["get", "selected"], 1], "#0071e3", ["==", ["get", "flagged"], 1], "#b45309", "#ffffff"],
        "line-width": ["case", ["==", ["get", "selected"], 1], 3, 1.6],
        "line-dasharray": [2, 1.2],
      },
      });
    map.addLayer({
      id: "length-line",
      type: "line",
      source: "lines",
      paint: { "line-color": "#0071e3", "line-width": 2.5 },
      });
  }
  syncImage(map, data.image);
}

function syncImage(map: maplibregl.Map, image: MapImage | null) {
  const current = map.getSource<maplibregl.ImageSource>("ortho");
  if (image && current) {
    const spec = current.serialize();
    if (spec.type !== "image" || spec.url !== image.url || JSON.stringify(spec.coordinates) !== JSON.stringify(image.coordinates)) current.updateImage(image);
    return;
  }
  if (map.getLayer("ortho")) map.removeLayer("ortho");
  if (map.getSource("ortho")) map.removeSource("ortho");
  if (!image) return;
  map.addSource("ortho", { type: "image", url: image.url, coordinates: image.coordinates });
  const before = map.getLayer("canopy-fill") ? "canopy-fill" : undefined;
  map.addLayer({ id: "ortho", type: "raster", source: "ortho" }, before);
  syncRasterZoom(map, image);
}

function syncRasterZoom(map: maplibregl.Map, image: MapImage | null) {
  if (!image?.width || !image.height) {
    if (map.getMaxZoom() !== DEFAULT_MAX_ZOOM) map.setMaxZoom(DEFAULT_MAX_ZOOM);
    return;
  }
  const scale = rasterPixelScale((lngLat) => map.project(lngLat), image.coordinates, image.width, image.height);
  if (!(scale > 0)) return;
  const maxZoom = rasterMaxZoom(map.getZoom(), scale);
  if (Math.abs(map.getMaxZoom() - maxZoom) > 1e-6) map.setMaxZoom(maxZoom);
  const resampling = rasterPastNative(scale) ? "nearest" : "linear";
  for (const id of ["ortho", "mosaic-detail"]) {
    if (map.getLayer(id) && map.getPaintProperty(id, "raster-resampling") !== resampling) {
      map.setPaintProperty(id, "raster-resampling", resampling);
    }
  }
}

function boundsOf(data: GeoJSON.FeatureCollection | null, image: MapImage | null): [[number, number], [number, number]] | null {
  if (!data?.features.length && !image) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const visit = (coords: unknown) => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === "number") {
      minX = Math.min(minX, coords[0] as number);
      minY = Math.min(minY, coords[1] as number);
      maxX = Math.max(maxX, coords[0] as number);
      maxY = Math.max(maxY, coords[1] as number);
      return;
    }
    coords.forEach(visit);
  };
  if (!data?.features.length) visit(image?.coordinates);
  for (const feature of data?.features ?? []) visit(feature.geometry && "coordinates" in feature.geometry ? feature.geometry.coordinates : null);
  if (!Number.isFinite(minX)) return null;
  return [
    [minX, minY],
    [maxX, maxY],
  ];
}
