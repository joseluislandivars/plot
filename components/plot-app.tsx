"use client";

import { Info, Layers, Minus, Plus } from "lucide-react";
import proj4 from "proj4";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { toast, Toaster } from "sonner";
import { UnitPicker } from "@/components/unit-picker";
import { displayValue, factor, guidance, inputText, type Unit } from "@/lib/units";
import { AreaPill } from "@/components/area-pill";
import { summarizeFieldArea } from "@/lib/area-pill";
import { LocalRun } from "@/components/local-run";
import { useLocalServerStopped } from "@/components/local-server-status";
import { LanguageToggle, useDocumentLanguage, useFill, useT } from "@/components/locale";
import { MapCanvas, type MapImage } from "@/components/map/MapCanvas";
import type { BasemapId } from "@/components/map/basemaps";
import { Button } from "@/components/ui/button";
import { fileStem, csvText, geojsonText, rowsFrom, shapefileZip, xlsxBlob } from "@/lib/export";
import { FLAG_LABEL } from "@/lib/i18n";
import { mapGeom, type Geom, type Position } from "@/lib/geometry";
import type { SuggestInput, Suggestion } from "@/lib/suggest";
import { assertParams, PEANUT_PARAMS, RICE_PARAMS, type MeasureParams } from "@/lib/measure";
import { loadBoundary, propertyNames } from "@/lib/plots";
import type { PreviewWorkerMessage, RgbPreview } from "@/lib/raster";
import type { ResultPlot, RunResult } from "@/lib/run";

type PairSlot = {
  key: number;
  rgb: File | null;
  chm: File | null;
};

type Preset = "rice" | "peanut" | "custom";

const emptyCollection = (): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features: [] });

export function PlotApp() {
  const [unit, setUnit] = useState<Unit>("ft");
  const t = useT();
  const fillText = useFill();
  const localStopped = useLocalServerStopped();
  useDocumentLanguage();
  const [pairs, setPairs] = useState<PairSlot[]>([{ key: 1, rgb: null, chm: null }]);
  const [boundary, setBoundary] = useState<File | null>(null);
  const [outlines, setOutlines] = useState<GeoJSON.FeatureCollection>(emptyCollection);
  const [previewKey, setPreviewKey] = useState<number | null>(null);
  const [plotCount, setPlotCount] = useState<number | null>(null);
  const [fields, setFields] = useState<string[]>([]);
  const [idField, setIdField] = useState("");
  const [fieldName, setFieldName] = useState("");
  const [preset, setPreset] = useState<Preset>("custom");
  const [overrides, setOverrides] = useState<Partial<Record<keyof MeasureParams, string>>>({});
  const input = useMemo<SuggestInput | null>(() => {
    if (!boundary || !plotCount) return null;
    const complete = pairs.flatMap(({ rgb, chm }) => rgb && chm ? [{ name: rgb.name, rgb, chm }] : []);
    return complete.length ? { boundary, pairs: complete } : null;
  }, [boundary, plotCount, pairs]);
  const [estimate, setEstimate] = useState<{ input: SuggestInput; value: Suggestion | null } | null>(null);
  const suggestion = estimate?.input === input ? estimate?.value : undefined;
  const estimating = preset === "custom" && input !== null && suggestion === undefined;
  const settings = preset === "rice" ? RICE_PARAMS : preset === "peanut" ? PEANUT_PARAMS : suggestion?.params ?? PEANUT_PARAMS;
  const field = (key: keyof MeasureParams) => overrides[key] ?? String(settings[key]);

  useEffect(() => {
    if (!input || !estimating) return;
    let worker: Worker | undefined;
    let active = true;
    const finish = (value: Suggestion | null) => {
      if (active) setEstimate({ input, value });
      worker?.terminate();
    };
    try {
      worker = new Worker(new URL("../workers/suggest.worker.ts", import.meta.url));
      worker.onmessage = (event: MessageEvent<Suggestion | null>) => finish(event.data);
      worker.onerror = worker.onmessageerror = () => finish(null);
      worker.postMessage(input);
    } catch {
      queueMicrotask(() => finish(null));
    }
    return () => {
      active = false;
      worker?.terminate();
    };
  }, [input, estimating]);

  const [autoExtend, setAutoExtend] = useState(true);
  const [includeLines, setIncludeLines] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ pct: number; template: string; values: Record<string, string | number> } | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [pairFilter, setPairFilter] = useState<"all" | number>("all");
  const [mapMenuOpen, setMapMenuOpen] = useState(false);
  const [basemap, setBasemap] = useState<BasemapId>("satellite");
  const [zoom, setZoom] = useState<{ dir: 1 | -1; n: number } | null>(null);
  const [gcpOpen, setGcpOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  const nextKey = useRef(2);
  const [halted, setHalted] = useState(false);

  useEffect(() => () => workerRef.current?.terminate(), []);

  if (!localStopped && halted) setHalted(false);
  if (localStopped) {
    if ((running || loading || estimating || progress || previewProgress.percent !== null) && !halted) setHalted(true);
    if (running) setRunning(false);
    if (loading) setLoading(false);
    if (progress) setProgress(null);
  }

  useEffect(() => {
    if (!localStopped) return;
    workerRef.current?.terminate();
    workerRef.current = null;
  }, [localStopped]);

  function stopRun() {
    workerRef.current?.terminate();
    workerRef.current = null;
    setRunning(false);
    setProgress(null);
  }

  async function chooseBoundary(file: File | null) {
    setBoundary(file);
    setOutlines(emptyCollection());
    setResult(null);
    setPlotCount(null);
    setFields([]);
    setIdField("");
    if (!file) return;
    setLoading(true);
    try {
      const loaded = await loadBoundary(file.name, await file.arrayBuffer());
      setPlotCount(loaded.features.length);
      setFields(propertyNames(loaded.features));
      if (loaded.crs.proj4) {
        try {
          const converter = proj4(loaded.crs.proj4, "WGS84");
          setOutlines({
            type: "FeatureCollection",
            features: loaded.features.map(({ geometry }, index) => ({
              type: "Feature",
              properties: { id: String(index), selected: 0, flagged: 0 },
              geometry: mapGeom(geometry, position => {
                const [x, y] = converter.forward(position);
                if (!Number.isFinite(x + y)) throw new Error("Invalid plot coordinates");
                return [x, y];
              }),
            })),
          });
        } catch {
          // A projection unavailable for display may still work for measurement.
          setOutlines(emptyCollection());
        }
      }
      return true;
    } catch (error) {
      setBoundary(null);
      toast.error(t(error instanceof Error ? error.message : "The run failed."));
    } finally {
      setLoading(false);
    }
  }

  function applyPreset(next: Preset) {
    setResult(null);
    setPreset(next);
    setOverrides({});
  }

  function editSetting(key: keyof MeasureParams, value: string) {
    // Keep the other displayed values stable when editing a fixed preset.
    const previous = preset === "custom" ? overrides :
      Object.fromEntries(Object.entries(settings).map(([name, number]) => [name, String(number)]));
    setOverrides({ ...previous, [key]: value });
    setPreset("custom");
  }

  async function run() {
    if (localStopped) return;
    const ready = pairs.filter((pair) => pair.rgb && pair.chm);
    if (!boundary || !ready.length || ready.length !== pairs.filter((pair) => pair.rgb || pair.chm).length) {
      toast.error(t(boundary ? "Each pair needs an RGB mosaic and a canopy height model." : "Choose plots and one RGB mosaic with a canopy height model."));
      return;
    }
    const params = { ...settings };
    for (const key of Object.keys(overrides) as (keyof MeasureParams)[]) params[key] = parseDecimal(field(key));
    try {
      assertParams(params);
    } catch (error) {
      toast.error(t(error instanceof Error ? error.message : "The run failed."));
      return;
    }
    workerRef.current?.terminate();
    let worker: Worker;
    try {
      worker = new Worker(new URL("../workers/measure.worker.ts", import.meta.url));
    } catch (error) {
      toast.error(t(error instanceof Error ? error.message : "The run failed."));
      return;
    }
    workerRef.current = worker;
    setRunning(true);
    setProgress({ pct: 2, template: "Opening the files", values: {} });
    setResult(null);
    setSelected(null);
    setPairFilter("all");
    worker.onmessage = (event: MessageEvent<{ type: string; pct?: number; template?: string; values?: Record<string, string | number>; result?: RunResult; message?: string }>) => {
      if (workerRef.current !== worker) return;
      const data = event.data;
      if (data.type === "progress" && data.template) {
        setProgress({ pct: data.pct ?? 0, template: data.template, values: data.values ?? {} });
      } else if (data.type === "result" && data.result) {
        setResult(data.result);
        stopRun();
      } else if (data.type === "error") {
        toast.error(t(data.message || "The run failed."));
        stopRun();
      }
    };
    const fail = () => {
      if (workerRef.current !== worker) return;
      stopRun();
      toast.error(t("The run failed."));
    };
    worker.onerror = fail;
    worker.onmessageerror = fail;
    try {
      const bytes = await boundary.arrayBuffer();
      if (workerRef.current !== worker) return;
      worker.postMessage({
        boundaryName: boundary.name,
        boundary: bytes,
        idField: idField || null,
        fieldName,
        params,
        autoExtend,
        pairs: ready.map((pair) => ({
          name: pair.rgb?.name ?? "mosaic",
          rgb: pair.rgb,
          chm: pair.chm,
        })),
      }, [bytes]);
    } catch {
      fail();
    }
  }

  function clearAll() {
    workerRef.current?.terminate();
    setPairs([{ key: nextKey.current++, rgb: null, chm: null }]);
    setBoundary(null);
    setOutlines(emptyCollection());
    setPreviewKey(null);
    setPlotCount(null);
    setFields([]);
    setIdField("");
    setFieldName("");
    applyPreset("custom");
    setEstimate(null);
    setPreview(null);
    previewProgress.set(null);
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setIncludeLines(true);
    setAutoExtend(true);
    setRunning(false);
    setProgress(null);
    setResult(null);
    setSelected(null);
    setPairFilter("all");
  }

  const visible = useMemo(() => {
    if (!result) return [];
    return pairFilter === "all" ? result.plots : result.plots.filter((plot) => plot.pair === pairFilter);
  }, [result, pairFilter]);

  const mapData = useMemo(() => projectResult(result, visible, selected), [result, visible, selected]);
  const areaSummary = useMemo(() => summarizeFieldArea(outlines.features, result ? mapData.plots.features : null), [outlines, result, mapData]);
  const mosaics = pairs.filter(pair => pair.rgb);
  const active = result && pairFilter !== "all" ? mosaics[pairFilter]
    : mosaics.find(pair => pair.key === previewKey) ?? mosaics[0];
  const file = active?.rgb ?? null;
  const [preview, setPreview] = useState<{ file: File; image: MapImage | null } | null>(null);
  const image = preview?.file === file ? preview?.image ?? null : null;
  const previewDone = useRef(false);
  const previewUrlRef = useRef<string | null>(null);
  const previewWorker = useRef<Worker | null>(null);
  useEffect(() => {
    previewDone.current = false;
    previewProgress.set(file ? 0 : null);
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreview(null);
  }, [file]);
  useEffect(() => {
    if (!file || estimating || running || localStopped) {
      previewWorker.current?.terminate();
      previewWorker.current = null;
      return;
    }
    if (previewDone.current) return;
    let worker: Worker | undefined;
    let current = true;
    const finish = (next: MapImage | null, done: boolean) => {
      if (!current) return;
      if (next) {
        const previous = previewUrlRef.current;
        previewUrlRef.current = next.url.startsWith("blob:") ? next.url : previewUrlRef.current;
        setPreview({ file, image: next });
        if (previous && previous !== next.url) URL.revokeObjectURL(previous);
      } else {
        previewProgress.set(-1);
        setPreview({ file, image: null });
      }
      if (done) {
        previewDone.current = Boolean(next);
        if (next) previewProgress.set(null);
        worker?.terminate();
        if (previewWorker.current === worker) previewWorker.current = null;
      }
    };
    const show = async (payload: (RgbPreview | { blob: Blob; corners: RgbPreview["corners"] }) & { sourceWidth: number }, percent: number) => {
      try {
        const mapped = "blob" in payload
          ? { url: URL.createObjectURL(payload.blob), coordinates: payload.corners, rasterWidth: payload.sourceWidth }
          : await previewUrl(payload);
        if (!current) {
          if (mapped?.url.startsWith("blob:")) URL.revokeObjectURL(mapped.url);
          return;
        }
        if (!mapped) return finish(null, true);
        previewProgress.set(percent === 100 ? null : percent);
        finish({ ...mapped, complete: percent === 100 }, percent === 100);
      } catch {
        finish(null, true);
      }
    };
    try {
      worker = new Worker(new URL("../workers/preview.worker.ts", import.meta.url));
      previewWorker.current = worker;
      worker.onmessage = ({ data }: MessageEvent<PreviewWorkerMessage>) => {
        if (!current) return;
        if (!data) return finish(null, true);
        if (data.type === "progress") {
          previewProgress.set(data.percent);
          return;
        }
        if (data.type === "frame") void show({ blob: data.blob, corners: data.corners, sourceWidth: data.sourceWidth }, data.percent);
        else void show({ ...data.preview, sourceWidth: data.sourceWidth }, data.percent);
      };
      worker.onerror = worker.onmessageerror = () => finish(null, true);
      worker.postMessage(file);
    } catch {
      queueMicrotask(() => finish(null, true));
    }
    return () => {
      current = false;
      worker?.terminate();
      if (previewWorker.current === worker) previewWorker.current = null;
    };
  }, [file, estimating, running, localStopped]);

  const mapNote = result && !mapData.ok ? "This coordinate system cannot be shown on the map. Downloads keep the mosaic coordinates." : null;

  const lengths = visible.map((plot) => plot.lengthM).filter((value): value is number => value != null);
  const median = lengths.length ? quantile(lengths, 0.5) : null;
  const fitKey = result ? `result:${pairFilter}:${visible.length}`
    : outlines.features.length ? "boundary" : image ? `mosaic:${active?.key}:${file?.name}` : "";

  async function download(kind: "csv" | "xlsx" | "geojson" | "shp") {
    if (!result) return;
    const rows = rowsFrom(visible);
    const stem = fileStem(fieldName);
    if (kind === "csv") saveText(`${stem}.csv`, csvText(rows, unit), "text/csv");
    if (kind === "geojson") saveText(`${stem}.geojson`, geojsonText(rows, result.crs, includeLines, unit), "application/geo+json");
    if (kind === "xlsx") saveBlob(`${stem}.xlsx`, await xlsxBlob(rows, unit));
    if (kind === "shp") saveBlob(`${stem}.zip`, await shapefileZip(rows, result.crs, includeLines, unit));
  }

  return (
    <main className="relative h-dvh">
      <Toaster theme="light" position="top-center" />
      <MapCanvas metric={unit === "m"} basemap={basemap} plots={result ? mapData.plots : outlines} canopy={mapData.canopy} lines={mapData.lines} image={image} detailFile={!running && image?.complete ? file : null} fitKey={fitKey} zoom={zoom} onSelect={setSelected} />
      <div className="map-chrome">
        <div className="language-pill glass pointer-events-auto w-fit rounded-full p-[5px]">
          <LanguageToggle className="bg-transparent" />
        </div>
        <div className="map-toolbar pointer-events-auto flex gap-2">
          <div className="map-tool-group glass flex h-10 overflow-hidden rounded-2xl">
            <IconButton label={t("Zoom in")} onClick={() => setZoom((item) => ({ dir: 1, n: (item?.n ?? 0) + 1 }))}>
              <Plus className="h-4 w-4" />
            </IconButton>
            <IconButton label={t("Zoom out")} onClick={() => setZoom((item) => ({ dir: -1, n: (item?.n ?? 0) + 1 }))}>
              <Minus className="h-4 w-4" />
            </IconButton>
          </div>
          <div className="map-tool-group relative glass flex h-10 rounded-2xl" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setMapMenuOpen(false); }} onKeyDown={(e) => { if (e.key === "Escape") setMapMenuOpen(false); }}>
            <IconButton label={t("Map style")} onClick={() => setMapMenuOpen(!mapMenuOpen)}>
              <Layers className="h-4 w-4" />
            </IconButton>
            {mapMenuOpen && (
              <div role="menu" className="map-style-menu absolute left-0 top-12 grid w-40 rounded-xl bg-white p-1 shadow-lg">
                {(["satellite", "none"] as const).map((id) => (
                  <button key={id} role="menuitemradio" aria-checked={basemap === id} className="rounded-lg px-2 py-1.5 text-left text-sm aria-checked:bg-black/5" onClick={() => { setBasemap(id); setMapMenuOpen(false); }}>
                    {t(id === "satellite" ? "Satellite" : "None")}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <PreviewProgress />
      </div>
      <div className="sheet-frame">
        <section className="results-sheet glass flex flex-col rounded-3xl">
          <div className="flex items-center justify-between px-4 pt-4">
            <h1 className="text-lg font-semibold tracking-tight">Plot</h1>
            <span className="text-xs text-muted">{t("Files stay in this browser.")}</span>
          </div>
          <LocalRun />
          <UnitPicker unit={unit} change={setUnit} />
          <fieldset disabled={running || loading || localStopped} onChangeCapture={() => setResult(null)}>
            <div className="flex flex-col gap-1 px-4 py-2">
              <FileSlot label={t("Boundary")} hint={t("GeoJSON or a zipped shapefile. Row and column become ids such as R01_C02.")} file={boundary} accept=".geojson,.json,.zip" onFile={(file) => void chooseBoundary(file)} />
              {plotCount != null ? <p className="text-xs text-muted">{fillText("{n} plots", { n: plotCount })}</p> : null}
              {fields.length ? (
                <label className="field">
                  <span>{t("Plot id")}</span>
                  <select value={idField} onChange={(event) => setIdField(event.target.value)}>
                    <option value="">{t("Auto")}</option>
                    {fields.map((field) => (
                      <option key={field} value={field}>
                        {field}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {plotCount && !outlines.features.length ? <p className="text-xs text-muted">{t("Cannot display the plot coordinates.")}</p> : null}
              {pairs.length === 1 ? (
                <>
                  <FileSlot label={t("RGB Orthomosaic")} hint={t("GeoTIFF. RGB with red, green and blue as bands 1–3. Use a projected CRS in metres.")} file={pairs[0].rgb} accept=".tif,.tiff" onFile={(file) => updatePair(pairs[0].key, { rgb: file })} />
                  <FileSlot label={t("CHM")} hint={t("GeoTIFF. Heights in metres.")} file={pairs[0].chm} accept=".tif,.tiff" onFile={(file) => updatePair(pairs[0].key, { chm: file })} />
                </>
              ) : pairs.map((pair, index) => (
                <div key={pair.key} className="rounded-2xl bg-black/[0.03] px-3 py-2">
                  <div className="flex items-center justify-between text-xs text-muted">
                    <span>{fillText("Pair {k}", { k: index + 1 })}</span>
                    <span className="flex gap-2">
                      {pair.rgb && mosaics.length > 1 && !result ? (
                        <button type="button" aria-pressed={active === pair} className="text-blue aria-pressed:font-semibold" onClick={() => setPreviewKey(pair.key)}>
                          {t("Preview")}
                        </button>
                      ) : null}
                      <button type="button" className="text-blue" onClick={() => { setResult(null); setPairs((current) => current.filter((item) => item.key !== pair.key)); }}>
                        {t("Remove")}
                      </button>
                    </span>
                  </div>
                  <FileSlot label={t("RGB Orthomosaic")} hint={t("GeoTIFF. RGB with red, green and blue as bands 1–3. Use a projected CRS in metres.")} file={pair.rgb} accept=".tif,.tiff" onFile={(file) => updatePair(pair.key, { rgb: file })} />
                  <FileSlot label={t("CHM")} hint={t("GeoTIFF. Heights in metres.")} file={pair.chm} accept=".tif,.tiff" onFile={(file) => updatePair(pair.key, { chm: file })} />
                </div>
              ))}
              <Button
                size="sm"
                className="self-start"
                onClick={() => setPairs((current) => [...current, { key: nextKey.current++, rgb: null, chm: null }])}
              >
                {t("Add a pair")}
              </Button>
              <button type="button" className="flex items-center gap-1 self-start text-xs text-muted" onClick={() => setGcpOpen(true)} title={t("Ground control")} aria-label={t("Ground control")}><Info className="h-4 w-4" />{t("Ground control")}</button>
            </div>
            <div className="border-t border-black/5 px-4 py-2">
              <h2 className="mb-1 text-sm font-medium">{t("Settings")}</h2>
              <div className="mb-1 flex flex-wrap items-center gap-2" role="group" aria-label={t("Preset")}>
                {(
                  [
                    ["custom", "Custom"],
                    ["rice", "Rice"],
                    ["peanut", "Peanut"],
                  ] as const
                ).map(([id, label]) => (
                  <span key={id} className="inline-flex items-center">
                    <Button size="sm" variant={preset === id ? "primary" : "secondary"} aria-pressed={preset === id} onClick={() => applyPreset(id)}>
                      {t(label)}
                    </Button>
                    {id === "custom" ? <ParameterInfo text={t("Add plots and both images to suggest settings.")} /> : null}
                  </span>
                ))}
              </div>
              {preset === "custom" && input ? (
                <p role="status" className="mb-1 text-xs text-muted">
                  {localStopped && estimating ? t("Stopped")
                    : estimating ? t("Sampling plots and canopy heights…")
                    : suggestion === null ? t("Could not estimate settings. Review the values before measuring.")
                    : !suggestion?.heightEstimated && overrides.minHeightM === undefined ? t("Too few green pixels with valid heights. Check the 0.05 m default.")
                    : Object.keys(overrides).length ? t("Manual edits kept. Select Custom again to restore suggestions.")
                    : t("Suggested from your files. Review or edit before measuring.")}
                </p>
              ) : null}
              <div className="grid grid-cols-2 min-[470px]:grid-cols-3 gap-x-2 gap-y-1">
                <NumberField unit={unit} label={t("Minimum height (m)")} hint={t("Pixels at or above this height are kept.")} value={field("minHeightM")} onChange={(value) => editSetting("minHeightM", value)} />
                <NumberField unit={unit} label={t("Buffer (m)")} hint={t("Extra distance around each plot before the length search.")} value={field("bufferM")} onChange={(value) => editSetting("bufferM", value)} />
                <NumberField unit={unit} label={t("Search length (m)")} hint={autoExtend ? t("Starting length. Plot can extend clipped ends.") : t("Long-axis distance centered on the plot.")} value={field("searchLengthM")} onChange={(value) => editSetting("searchLengthM", value)} />
                <label className="field col-span-full">
                  <span className="flex items-center">{t("Field name")}<ParameterInfo text={t("Optional label copied into the results.")} /></span>
                  <input type="text" value={fieldName} maxLength={80} onChange={(event) => setFieldName(event.target.value)} />
                </label>
              </div>
              <details className="mt-2 rounded-2xl bg-black/[0.03] px-3 py-2 text-sm">
                <summary className="cursor-pointer"><span className="inline-flex items-center">{t("Advanced")}<ParameterInfo text={t("Plot retries clipped ends without entering neighboring searches. Turn this off in Advanced for a fixed length.")} /></span></summary>
                <label className="mt-2 flex items-center gap-2 text-[13px]">
                  <input type="checkbox" checked={autoExtend} onChange={event => setAutoExtend(event.target.checked)} />
                  {t("Extend clipped searches automatically")}
                </label>
                <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1">
                  <NumberField unit={unit} label={t("Seed inset (m)")} hint={t("How far inside the plot the seed sits.")} value={field("seedInsetM")} onChange={(value) => editSetting("seedInsetM", value)} />
                  <NumberField unit={unit} label={t("Bridge radius (m)")} hint={t("Joins nearby canopy pixels for grouping only.")} value={field("bridgeRadiusM")} onChange={(value) => editSetting("bridgeRadiusM", value)} />
                  <NumberField unit={unit} label={t("Minimum component (m²)")} hint={t("Drops pieces smaller than this area.")} value={field("minComponentM2")} onChange={(value) => editSetting("minComponentM2", value)} />
                </div>
              </details>
            </div>
          </fieldset>
            <div className="flex flex-col gap-3 px-4 pb-3">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={includeLines} onChange={(event) => setIncludeLines(event.target.checked)} />
                {t("Include length lines")}
              </label>
              <div className="flex gap-2">
                <Button variant={running ? "secondary" : "primary"} className="flex-1" disabled={loading || estimating || localStopped} onClick={running ? stopRun : run}>
                  {running ? t("Cancel") : t("Measure")}
                </Button>
                <Button disabled={loading || running} onClick={clearAll}>{t("Clear")}</Button>
              </div>
              {localStopped && (halted || running || progress) ? (
                <div role="status" className="text-xs text-muted">{t("Stopped")}</div>
              ) : progress ? (
                <div role="status">
                  <div className="mb-1 flex justify-between text-xs text-muted">
                    <span className="task-progress">{fillText(progress.template, progress.values)}</span>
                    <span>{Math.round(progress.pct)}%</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-black/10">
                    <div className="h-full bg-blue" style={{ width: `${progress.pct}%` }} />
                  </div>
                </div>
              ) : null}
            </div>
            <div className="border-t border-black/5 px-4 py-3">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-medium">{t("Results")}</h2>
                {median != null ? <span className="text-xs text-muted">{fillText("Median length {m} m", { m: (median * factor(unit)).toFixed(2) }).replace(/ m$/, " " + unit)}</span> : null}
              </div>
              {mapNote ? <p className="mb-2 text-xs text-muted">{t(mapNote)}</p> : null}
              {result && mosaics.length > 1 ? (
                <label className="field mb-2">
                  <span>{t("Mosaic")}</span>
                  <select value={String(pairFilter)} onChange={(event) => setPairFilter(event.target.value === "all" ? "all" : Number(event.target.value))}>
                    <option value="all">{t("All pairs")}</option>
                    {mosaics.map((pair, index) => (
                      <option key={pair.key} value={index}>
                        {pair.rgb?.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {visible.length ? (
                <div className="max-h-64 overflow-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="sticky top-0 bg-white/90 text-xs text-muted">
                      <tr>
                        <th className="py-1 pr-2 font-medium">{t("Plot id")}</th>
                        <th className="py-1 pr-2 font-medium">{t("Length")} ({unit})</th>
                        <th className="py-1 pr-2 font-medium">{t("Width")} ({unit})</th>
                        <th className="py-1 pr-2 font-medium">{t("Area")} ({unit}²)</th>
                        <th className="py-1 pr-2 font-medium">{t("Cover")} (%)</th>
                        <th className="py-1 font-medium"><span className="flex items-center">{t("Flags")}<ParameterInfo text={t("No canopy: nothing passed the filters. May be clipped: the canopy reaches the end of the search. Low valid data: less than half of the search has usable pixels. Outside the mosaic: the search missed the image.")} /></span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((plot) => {
                        const key = plotKey(plot);
                        return (
                          <tr key={key} className={selected === key ? "bg-blue/10" : undefined} onClick={() => setSelected(key)}>
                            <td className="border-t border-black/5 py-1 pr-2">{plot.id}</td>
                            <td className="border-t border-black/5 py-1 pr-2 tabular-nums">{formatNum(displayValue(plot.lengthM, unit), 3)}</td>
                            <td className="border-t border-black/5 py-1 pr-2 tabular-nums">{formatNum(displayValue(plot.widthM, unit), 3)}</td>
                            <td className="border-t border-black/5 py-1 pr-2 tabular-nums">{formatNum(displayValue(plot.areaM2, unit, true), 2)}</td>
                            <td className="border-t border-black/5 py-1 pr-2 tabular-nums">{formatNum(plot.coverPct, 1)}</td>
                            <td className="border-t border-black/5 py-1 text-xs text-muted">
                              {plot.flags.map((flag) => t(FLAG_LABEL[flag] ?? flag)).join("; ")}
                              {plot.searchLengthM > parseDecimal(field("searchLengthM")) && (
                                <div className="whitespace-nowrap">{fillText("Search extended to {m} m", { m: formatNum(displayValue(plot.searchLengthM, unit), 3) }).replace(/ m$/, " " + unit)}</div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-sm text-muted">{t("No measurements yet.")}</p>
              )}
              {result ? (
                <div className="mt-3">
                  <h2 className="mb-2 text-sm font-medium">{t("Downloads")}</h2>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => void download("csv")}>{t("CSV")}</Button>
                    <Button size="sm" onClick={() => void download("xlsx")}>{t("Excel")}</Button>
                    <Button size="sm" onClick={() => void download("geojson")}>{t("GeoJSON")}</Button>
                    <Button size="sm" onClick={() => void download("shp")}>{t("Shapefile")}</Button>
                  </div>
                </div>
              ) : null}
            </div>
          <footer className="border-t border-black/5 px-4 py-3 text-xs leading-5 text-muted">
            {t("Developed by")} <strong>Jose L. Landivar Scott</strong>.{" "}
            {t("Plot is a personal project and is not affiliated with or endorsed by Texas A&M AgriLife Research.")}
          </footer>
        </section>
      </div>
      {areaSummary ? (
        <div className="map-dock">
          <AreaPill metric={unit === "m"} label={t("Field")} summary={areaSummary} />
        </div>
      ) : null}
      <div className="map-legend pointer-events-none absolute z-20 items-center rounded-full bg-white/90 px-3 text-xs text-ink shadow">
        <span>{t("Plots")}</span>
        <span className="h-0 w-6 border-t border-dashed border-ink" />
        <span className="text-[#c8960a]">{t("Canopy")}</span>
        <span className="h-0.5 w-6 bg-[#f5c542]" />
        <span className="text-blue">{t("Length")}</span>
        <span className="h-0.5 w-6 bg-blue" />
      </div>
      {gcpOpen ? (
        <div className="absolute inset-0 z-40 grid place-items-center bg-black/20 p-4" onClick={() => setGcpOpen(false)}>
          <div className="glass max-h-[80dvh] max-w-md overflow-auto rounded-3xl p-5" role="dialog" aria-labelledby="gcp-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="gcp-title" className="text-base font-semibold">{t("Ground control")}</h2>
            <ul className="mt-2 flex list-disc flex-col gap-2 pl-4 text-sm leading-snug">
              <li>{guidance(t("A phone GPS is typically off by 3–5 m or more. That is not enough for canopy measurements."), unit)}</li>
              <li>{guidance(t("Survey GCPs with a GNSS receiver and RTK, on a tripod over the target center (for example an Emlid RS2+). That typically gets about 1–2 cm horizontal and 2–3 cm vertical."), unit)}</li>
              <li>{t("One correction service is u-blox Thingstream PointPerfect Flex, which sends RTCM over NTRIP/IP. That is only a suggestion.")}</li>
              <li>{t("Without a GNSS receiver, keep the GCPs in the same spots and process every flight with the same GCP coordinate file; the dates will line up with each other, but not with true ground positions.")}</li>
              <li>{t("Even with an RTK drone, survey a few targets with GNSS on a tripod and use them as checkpoints; it's the standard way to verify the map's accuracy.")}</li>
            </ul>
            <Button className="mt-4" onClick={() => setGcpOpen(false)}>{t("Close")}</Button>
          </div>
        </div>
      ) : null}
    </main>
  );

  function updatePair(key: number, patch: Partial<PairSlot>) {
    if (patch.rgb) setPreviewKey(key);
    setPairs((current) => current.map((pair) => (pair.key === key ? { ...pair, ...patch } : pair)));
    setResult(null);
  }
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="grid h-10 w-10 place-items-center text-ink hover:bg-black/5">
      {children}
    </button>
  );
}

function ParameterInfo({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const pinned = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLSpanElement>(null);
  // Keep the popover on screen when the icon sits near the bottom edge.
  useEffect(() => {
    const tip = popup.current;
    const rect = trigger.current?.getBoundingClientRect();
    if (!open || !tip || !rect) return;
    const height = tip.offsetHeight;
    if (position.top + height > window.innerHeight - 8 && rect.top - height - 2 >= 8) {
      setPosition((current) => ({ ...current, top: rect.top - height - 2 }));
    }
  }, [open, position.top]);
  const show = () => { const rect = trigger.current?.getBoundingClientRect(); if (rect) setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 240)), top: rect.bottom + 2 }); setOpen(true); };
  const close = () => { if (!pinned.current) setOpen(false); };
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (pinned.current && !trigger.current?.contains(event.target as Node) && !popup.current?.contains(event.target as Node)) { pinned.current = false; setOpen(false); } };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  return <span className="inline-flex">
    <button ref={trigger} type="button" aria-label={text} aria-expanded={open} className="grid h-8 w-7 shrink-0 place-items-center rounded-full text-muted" onMouseEnter={show} onMouseLeave={close} onFocus={show} onBlur={close} onKeyDown={(event) => { if (event.key === "Escape") { pinned.current = false; setOpen(false); } }} onClick={(event) => { event.preventDefault(); pinned.current = !pinned.current; if (pinned.current) show(); else setOpen(false); }}><Info className="h-3.5 w-3.5" aria-hidden /></button>
    {open ? createPortal(<span ref={popup} role="tooltip" style={{ left: position.left, top: position.top }} className="fixed z-50 w-max max-w-[16rem] rounded-lg bg-white px-2 py-1 text-xs leading-snug text-ink shadow">{text}</span>, document.body) : null}
  </span>;
}

function FileSlot({ label, hint, file, accept, onFile }: { label: string; hint: string; file: File | null; accept: string; onFile: (file: File | null) => void }) {
  const t = useT();
  return (
    <div className="file-row">
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <span className="shrink-0 text-sm">{label}</span>
        <ParameterInfo text={hint} />
        <span className="truncate text-xs text-muted" title={file?.name}>{file?.name}</span>
      </div>
      <label>
        <input className="sr-only" type="file" aria-label={label} accept={accept} onChange={(event) => { onFile(event.target.files?.[0] ?? null); event.target.value = ""; }} />
        <span className="inline-flex h-8 cursor-pointer items-center rounded-full bg-black/5 px-3 text-[13px]">{file ? t("Replace") : t("Choose")}</span>
      </label>
    </div>
  );
}

function NumberField({ label, hint, value, onChange, unit }: { unit: Unit; label: string; hint: string; value: string; onChange: (value: string) => void }) {
  const scale = factor(unit, label.includes("²"));
  // Keep incomplete decimals while typing. Never use rounded display text to switch units.
  const [draft, setDraft] = useState<{ text: string; source: string; unit: Unit } | null>(null);
  const text = draft?.source === value && draft.unit === unit ? draft.text : inputText(parseDecimal(value), scale);
  return (
    <label className="field">
      <span className="flex items-center">{label.replace("(m", "(" + unit)}<ParameterInfo text={hint} /></span>
      <input type="text" value={text} inputMode="decimal" onBlur={() => setDraft(null)} onChange={(event) => {
        const text = event.target.value;
        const source = text.trim() ? String(parseDecimal(text) / scale) : "";
        setDraft({ text, source, unit });
        onChange(source);
      }} />
    </label>
  );
}

function parseDecimal(value: string) {
  return value.trim() ? Number(value.trim().replace(",", ".")) : NaN;
}

function formatNum(value: number | null, digits: number) {
  return value == null || !Number.isFinite(value) ? "—" : value.toFixed(digits);
}

function plotKey(plot: ResultPlot) {
  return `${plot.pair}:${plot.id}`;
}

function quantile(values: number[], q: number) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * q;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  if (lo === hi) return sorted[lo];
  return sorted[lo] * (hi - index) + sorted[hi] * (index - lo);
}

function projectResult(result: RunResult | null, plots: ResultPlot[], selected: string | null) {
  if (!result?.crs.proj4) return { ok: true, plots: emptyCollection(), canopy: emptyCollection(), lines: emptyCollection() };
  try {
    const project = (geometry: Geom) =>
      mapGeom(geometry, (position) => {
        const out = proj4(result.crs.proj4 as string, "WGS84", position);
        return [out[0], out[1]] as Position;
      });
    const features = plots.map((plot) => ({
      type: "Feature" as const,
      properties: { id: plotKey(plot), flagged: plot.flags.length ? 1 : 0, selected: plotKey(plot) === selected ? 1 : 0 },
      geometry: project(plot.plot),
    }));
    const canopy = plots
      .filter((plot) => plot.extent)
      .map((plot) => ({
        type: "Feature" as const,
        properties: { id: plotKey(plot) },
        geometry: project(plot.extent as Geom),
      }));
    const lines = plots
      .filter((plot) => plot.lengthLine)
      .map((plot) => ({
        type: "Feature" as const,
        properties: { id: plotKey(plot) },
        geometry: {
          type: "LineString" as const,
          coordinates: (plot.lengthLine as Position[]).map((position) => proj4(result.crs.proj4 as string, "WGS84", position)),
        },
      }));
    return {
      ok: true,
      plots: { type: "FeatureCollection" as const, features },
      canopy: { type: "FeatureCollection" as const, features: canopy },
      lines: { type: "FeatureCollection" as const, features: lines },
    };
  } catch {
    return { ok: false, plots: emptyCollection(), canopy: emptyCollection(), lines: emptyCollection() };
  }
}

const previewProgress = {
  percent: null as number | null,
  listeners: new Set<() => void>(),
  set(percent: number | null) {
    if (this.percent === percent) return;
    this.percent = percent;
    this.listeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void) {
    previewProgress.listeners.add(listener);
    return () => { previewProgress.listeners.delete(listener); };
  },
};

function PreviewProgress() {
  const t = useT();
  const localStopped = useLocalServerStopped();
  const previewPercent = useSyncExternalStore(previewProgress.subscribe, () => previewProgress.percent, () => null);
  if (localStopped && previewPercent !== null) {
    return (
      <div role="status" className="glass flex items-center gap-2 self-start rounded-full px-3 py-1.5 text-xs">
        {t("Stopped")}
      </div>
    );
  }
  if (previewPercent === null) return null;
  return (
    <div role="status" className="glass flex items-center gap-2 self-start rounded-full px-3 py-1.5 text-xs">
      {previewPercent < 0 ? t("Mosaic preview unavailable. Check the file and its coordinates.") : <>
        {t("Mosaic preview")}
        <div className="h-1 w-16 overflow-hidden rounded-full bg-black/10">
          <div className="h-full bg-blue" style={{ width: previewPercent + "%" }} />
        </div>
        <span className="tabular-nums">{previewPercent}%</span>
      </>}
    </div>
  );
}

async function previewUrl(preview: RgbPreview & { sourceWidth?: number }): Promise<MapImage | null> {
  const canvas = document.createElement("canvas");
  canvas.width = preview.width;
  canvas.height = preview.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(preview.width, preview.height);
  image.data.set(preview.rgba);
  context.putImageData(image, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return null;
  return { url: URL.createObjectURL(blob), coordinates: preview.corners, rasterWidth: preview.sourceWidth };
}

function saveText(name: string, text: string, type: string) {
  saveBlob(name, new Blob([text], { type }));
}

function saveBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
