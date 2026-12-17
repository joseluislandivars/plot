"use client";

import { Layers, Minus, Plus } from "lucide-react";
import proj4 from "proj4";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast, Toaster } from "sonner";
import { LocalRun, sampleFile } from "@/components/local-run";
import { LanguageToggle, useDocumentLanguage, useFill, useT } from "@/components/locale";
import { MapCanvas, type MapImage } from "@/components/map/MapCanvas";
import type { BasemapId } from "@/components/map/basemaps";
import { Button } from "@/components/ui/button";
import { fileStem, csvText, geojsonText, rowsFrom, shapefileZip, xlsxBlob } from "@/lib/export";
import { FLAG_LABEL } from "@/lib/i18n";
import { mapGeom, type Geom, type Position } from "@/lib/geometry";
import { assertParams, type MeasureParams } from "@/lib/measure";
import { loadBoundary, propertyNames } from "@/lib/plots";
import type { ResultPlot, RunResult } from "@/lib/run";

type PairSlot = {
  key: number;
  rgb: File | null;
  chm: File | null;
};

type Preset = "rice" | "peanut" | "custom";

const emptyCollection = (): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features: [] });

export function PlotApp() {
  const t = useT();
  const fillText = useFill();
  useDocumentLanguage();
  const [pairs, setPairs] = useState<PairSlot[]>([{ key: 1, rgb: null, chm: null }]);
  const [boundary, setBoundary] = useState<File | null>(null);
  const [plotCount, setPlotCount] = useState<number | null>(null);
  const [fields, setFields] = useState<string[]>([]);
  const [idField, setIdField] = useState("");
  const [fieldName, setFieldName] = useState("");
  const [preset, setPreset] = useState<Preset>("peanut");
  const [minHeight, setMinHeight] = useState("0.05");
  const [buffer, setBuffer] = useState("1");
  const [searchLength, setSearchLength] = useState("7");
  const [seedInset, setSeedInset] = useState("0.1");
  const [bridge, setBridge] = useState("0.03");
  const [minComponent, setMinComponent] = useState("0.01");
  const [includeLines, setIncludeLines] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ pct: number; template: string; values: Record<string, string | number> } | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [pairFilter, setPairFilter] = useState<"all" | number>("all");
  const [mapMenuOpen, setMapMenuOpen] = useState(false);
  const [basemap, setBasemap] = useState<BasemapId>("satellite");
  const [zoom, setZoom] = useState<{ dir: 1 | -1; n: number } | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const workerRef = useRef<Worker | null>(null);
  const nextKey = useRef(2);

  useEffect(() => () => workerRef.current?.terminate(), []);

  function stopRun() {
    workerRef.current?.terminate();
    workerRef.current = null;
    setRunning(false);
    setProgress(null);
  }

  async function loadSample() {
    setLoading(true);
    try {
      const [plots, mosaic, heights] = await Promise.all([
        sampleFile("plots.geojson"), sampleFile("mosaic.tif"), sampleFile("height.tif"),
      ]);
      setBasemap("none");
      await chooseBoundary(plots);
      setPairs([{ key: nextKey.current++, rgb: mosaic, chm: heights }]);
      applyPreset("peanut");
    } catch {
      toast.error(t("Could not load the sample."));
    } finally {
      setLoading(false);
    }
  }

  async function chooseBoundary(file: File | null) {
    setBoundary(file);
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
    if (next === "rice") {
      setMinHeight("0.30");
      setBuffer("0.5");
      setSearchLength("7");
    }
    if (next === "peanut") {
      setMinHeight("0.05");
      setBuffer("1");
      setSearchLength("7");
    }
  }

  function editSetting(which: "height" | "buffer" | "search", value: string) {
    setPreset("custom");
    if (which === "height") setMinHeight(value);
    if (which === "buffer") setBuffer(value);
    if (which === "search") setSearchLength(value);
  }

  async function run() {
    const ready = pairs.filter((pair) => pair.rgb && pair.chm);
    if (!boundary || !ready.length || ready.length !== pairs.filter((pair) => pair.rgb || pair.chm).length) {
      toast.error(t(boundary ? "Each pair needs an RGB mosaic and a canopy height model." : "Choose plots and one RGB mosaic with a canopy height model."));
      return;
    }
    const params = readParams(minHeight, buffer, searchLength, seedInset, bridge, minComponent);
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
    setPlotCount(null);
    setFields([]);
    setIdField("");
    setFieldName("");
    applyPreset("peanut");
    setSeedInset("0.1");
    setBridge("0.03");
    setMinComponent("0.01");
    setIncludeLines(true);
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
  const image = useMemo(() => previewUrl(result, pairFilter), [result, pairFilter]);

  const mapNote = result && !mapData.ok ? "This coordinate system cannot be shown on the map. Downloads keep the mosaic coordinates." : null;

  const lengths = visible.map((plot) => plot.lengthM).filter((value): value is number => value != null);
  const median = lengths.length ? quantile(lengths, 0.5) : null;
  const fitKey = result ? `${pairFilter}:${visible.length}:${result.plots.length}` : "";

  async function download(kind: "csv" | "xlsx" | "geojson" | "shp") {
    if (!result) return;
    const rows = rowsFrom(visible);
    const stem = fileStem(fieldName);
    if (kind === "csv") saveText(`${stem}.csv`, csvText(rows), "text/csv");
    if (kind === "geojson") saveText(`${stem}.geojson`, geojsonText(rows, result.crs, includeLines), "application/geo+json");
    if (kind === "xlsx") saveBlob(`${stem}.xlsx`, await xlsxBlob(rows));
    if (kind === "shp") saveBlob(`${stem}.zip`, await shapefileZip(rows, result.crs, includeLines));
  }

  return (
    <main className="relative h-dvh">
      <Toaster theme="light" position="top-center" />
      <MapCanvas basemap={basemap} plots={mapData.plots} canopy={mapData.canopy} lines={mapData.lines} image={image} fitKey={fitKey} zoom={zoom} onSelect={setSelected} />
      <div className="map-chrome">
        <div className="brand-bar glass pointer-events-auto flex items-center gap-2 pl-4 pr-2 py-2">
          <div className="min-w-0">
            <div className="text-[15px] font-semibold tracking-tight">Plot</div>
            <p className="text-xs text-muted">{t("Measure canopy length, width, area, and cover.")}</p>
          </div>
          <LanguageToggle />
        </div>
        <div className="pointer-events-auto flex gap-2">
          <div className="glass flex h-10 overflow-hidden rounded-2xl">
            <IconButton label={t("Zoom in")} onClick={() => setZoom((item) => ({ dir: 1, n: (item?.n ?? 0) + 1 }))}>
              <Plus className="h-4 w-4" />
            </IconButton>
            <IconButton label={t("Zoom out")} onClick={() => setZoom((item) => ({ dir: -1, n: (item?.n ?? 0) + 1 }))}>
              <Minus className="h-4 w-4" />
            </IconButton>
          </div>
          <div className="relative glass flex h-10 rounded-2xl" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setMapMenuOpen(false); }} onKeyDown={(e) => { if (e.key === "Escape") setMapMenuOpen(false); }}>
            <IconButton label={t("Map style")} onClick={() => setMapMenuOpen(!mapMenuOpen)}>
              <Layers className="h-4 w-4" />
            </IconButton>
            {mapMenuOpen && (
              <div role="menu" className="absolute left-0 top-12 grid w-40 rounded-xl bg-white p-1 shadow-lg">
                {(["satellite", "none"] as const).map((id) => (
                  <button key={id} role="menuitemradio" aria-checked={basemap === id} className="rounded-lg px-2 py-1.5 text-left text-sm aria-checked:bg-black/5" onClick={() => { setBasemap(id); setMapMenuOpen(false); }}>
                    {t(id === "satellite" ? "Satellite" : "None")}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button type="button" className="glass h-10 rounded-2xl px-3 text-sm" onClick={() => setHelpOpen(true)}>
            {t("Help")}
          </button>
        </div>
      </div>
      <div className="sheet-frame">
        <section className="results-sheet glass flex flex-col rounded-3xl">
          <div className="flex items-center justify-between px-4 pt-4 pb-2">
            <h1 className="text-lg font-semibold tracking-tight">Plot</h1>
            <span className="text-xs text-muted">{t("Files stay in this browser.")}</span>
          </div>
          <div className="sheet-scroll flex min-h-0 flex-1 flex-col overflow-auto">
          <LocalRun />
          <fieldset disabled={running || loading} onChangeCapture={() => setResult(null)}>
            {!boundary && pairs.every((pair) => !pair.rgb && !pair.chm) ? (
              <button type="button" className="mx-4 mt-3 text-[13px] font-medium text-blue" onClick={loadSample}>
                {t("Load sample field")}
              </button>
            ) : null}
            <div className="flex flex-col gap-2 px-4 py-3">
              <FileSlot label={t("Plots")} hint={t("GeoJSON or a zipped shapefile. Row and column become ids such as R01_C02 when they are present.")} file={boundary} accept=".geojson,.json,.zip" onFile={(file) => void chooseBoundary(file)} />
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
            </div>
            <div className="flex flex-col gap-2 border-t border-black/5 px-4 py-3">
              <h2 className="text-sm font-medium">{t("Imagery")}</h2>
              {pairs.map((pair, index) => (
                <div key={pair.key} className="rounded-2xl bg-black/[0.03] px-3 py-2">
                  <div className="flex items-center justify-between text-xs text-muted">
                    <span>{fillText("Pair {k}", { k: index + 1 })}</span>
                    {pairs.length > 1 ? (
                      <button type="button" className="text-blue" onClick={() => { setResult(null); setPairs((current) => current.filter((item) => item.key !== pair.key)); }}>
                        {t("Remove")}
                      </button>
                    ) : null}
                  </div>
                  <FileSlot label={t("RGB mosaic")} hint={t("GeoTIFF")} file={pair.rgb} accept=".tif,.tiff" onFile={(file) => updatePair(pair.key, { rgb: file })} />
                  <FileSlot label={t("Canopy height model")} hint={t("GeoTIFF")} file={pair.chm} accept=".tif,.tiff" onFile={(file) => updatePair(pair.key, { chm: file })} />
                </div>
              ))}
              <Button
                size="sm"
                className="self-start"
                onClick={() => setPairs((current) => [...current, { key: nextKey.current++, rgb: null, chm: null }])}
              >
                {t("Add a pair")}
              </Button>
            </div>
            <div className="flex flex-col gap-3 border-t border-black/5 px-4 py-3">
              <h2 className="text-sm font-medium">{t("Settings")}</h2>
              <div className="flex flex-wrap gap-2" role="group" aria-label={t("Preset")}>
                {(
                  [
                    ["rice", "Rice"],
                    ["peanut", "Peanut"],
                    ["custom", "Custom"],
                  ] as const
                ).map(([id, label]) => (
                  <Button key={id} size="sm" variant={preset === id ? "primary" : "secondary"} aria-pressed={preset === id} onClick={() => applyPreset(id)}>
                    {t(label)}
                  </Button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <NumberField label={t("Minimum height (m)")} hint={t("Pixels at or above this height are kept.")} value={minHeight} onChange={(value) => editSetting("height", value)} />
                <NumberField label={t("Buffer (m)")} hint={t("Extra distance around each plot before the length search.")} value={buffer} onChange={(value) => editSetting("buffer", value)} />
                <NumberField label={t("Search length (m)")} hint={t("Long-axis distance centered on the plot.")} value={searchLength} onChange={(value) => editSetting("search", value)} />
                <label className="field col-span-2">
                  <span>{t("Field name")}</span>
                  <input value={fieldName} maxLength={80} onChange={(event) => setFieldName(event.target.value)} />
                  <span>{t("Optional label copied into the results.")}</span>
                </label>
              </div>
              <details className="rounded-2xl bg-black/[0.03] px-3 py-2 text-sm">
                <summary className="cursor-pointer">{t("Advanced")}</summary>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <NumberField label={t("Seed inset (m)")} hint={t("How far inside the plot the seed sits.")} value={seedInset} onChange={setSeedInset} />
                  <NumberField label={t("Bridge radius (m)")} hint={t("Joins nearby canopy pixels for grouping only.")} value={bridge} onChange={setBridge} />
                  <NumberField label={t("Minimum component (m²)")} hint={t("Drops pieces smaller than this area.")} value={minComponent} onChange={setMinComponent} />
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
                <Button variant={running ? "secondary" : "primary"} className="flex-1" disabled={loading} onClick={running ? stopRun : run}>
                  {running ? t("Cancel") : t("Measure")}
                </Button>
                <Button disabled={loading || running} onClick={clearAll}>{t("Clear")}</Button>
              </div>
              {progress ? (
                <div role="status">
                  <div className="mb-1 flex justify-between text-xs text-muted">
                    <span>{fillText(progress.template, progress.values)}</span>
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
                {median != null ? <span className="text-xs text-muted">{fillText("Median length {m} m", { m: median.toFixed(2) })}</span> : null}
              </div>
              {mapNote ? <p className="mb-2 text-xs text-muted">{t(mapNote)}</p> : null}
              {result && result.previews.length > 1 ? (
                <label className="field mb-2">
                  <span>{t("Mosaic")}</span>
                  <select value={String(pairFilter)} onChange={(event) => setPairFilter(event.target.value === "all" ? "all" : Number(event.target.value))}>
                    <option value="all">{t("All pairs")}</option>
                    {result.previews.map((preview) => (
                      <option key={preview.pair} value={preview.pair}>
                        {preview.name}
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
                        <th className="py-1 pr-2 font-medium">{t("Length")} (m)</th>
                        <th className="py-1 pr-2 font-medium">{t("Width")} (m)</th>
                        <th className="py-1 pr-2 font-medium">{t("Area")} (m²)</th>
                        <th className="py-1 pr-2 font-medium">{t("Cover")} (%)</th>
                        <th className="py-1 font-medium">{t("Flags")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((plot) => {
                        const key = plotKey(plot);
                        return (
                          <tr key={key} className={selected === key ? "bg-blue/10" : undefined} onClick={() => setSelected(key)}>
                            <td className="border-t border-black/5 py-1 pr-2">{plot.id}</td>
                            <td className="border-t border-black/5 py-1 pr-2 tabular-nums">{formatNum(plot.lengthM, 3)}</td>
                            <td className="border-t border-black/5 py-1 pr-2 tabular-nums">{formatNum(plot.widthM, 3)}</td>
                            <td className="border-t border-black/5 py-1 pr-2 tabular-nums">{formatNum(plot.areaM2, 2)}</td>
                            <td className="border-t border-black/5 py-1 pr-2 tabular-nums">{formatNum(plot.coverPct, 1)}</td>
                            <td className="border-t border-black/5 py-1 text-xs text-muted">{plot.flags.map((flag) => t(FLAG_LABEL[flag] ?? flag)).join("; ")}</td>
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
            {t("Developed by")} <strong>Jose Luis Landivar Scott</strong>.{" "}
            {t("Plot is a personal project and is not affiliated with or endorsed by Texas A&M AgriLife Research.")}
          </footer>
          </div>
        </section>
      </div>
      <div className="pointer-events-none absolute bottom-14 left-14 z-20 hidden items-center gap-3 rounded-full bg-white/90 px-3 py-1.5 text-xs text-ink shadow min-[950px]:flex">
        <span>{t("Plots")}</span>
        <span className="h-0 w-6 border-t border-dashed border-ink" />
        <span className="text-[#c8960a]">{t("Canopy")}</span>
        <span className="h-0.5 w-6 bg-[#f5c542]" />
        <span className="text-blue">{t("Length")}</span>
        <span className="h-0.5 w-6 bg-blue" />
      </div>
      {helpOpen ? (
        <div className="absolute inset-0 z-40 grid place-items-center bg-black/20 p-4" onClick={() => setHelpOpen(false)}>
          <div className="glass max-h-[80dvh] max-w-md overflow-auto rounded-3xl p-5" role="dialog" aria-labelledby="help-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="help-title" className="text-base font-semibold">{t("Method")}</h2>
            <ul className="mt-2 flex list-disc flex-col gap-2 pl-4 text-sm leading-snug">
              <li>{t("A pixel is canopy when Canopeo marks vegetation and the height is at least the minimum.")}</li>
              <li>{t("The plot interior is always kept. Only the extra search ring is kept clear of neighbors.")}</li>
              <li>{t("Length and width follow the plot axes. The reported distances are geodesic metres on WGS84.")}</li>
              <li>{t("Area is the canopy pixel count times the pixel area. Cover is the vegetation share of the usable pixels.")}</li>
              <li>{t("The mosaic must use a projected CRS in metres. A geographic mosaic is refused.")}</li>
              <li>{t("A height model in another CRS is sampled onto the mosaic grid.")}</li>
              <li>{t("Rice is 0.30 m height, 0.5 m buffer, and 7 m search. Peanut is 0.05 m, 1 m, and 7 m.")}</li>
              <li>{t("No canopy means nothing passed the filters.")}</li>
              <li>{t("May be clipped means the canopy reaches the end of the search.")}</li>
              <li>{t("Low valid data means less than half of the search has usable pixels.")}</li>
              <li>{t("Outside the mosaic means the search missed the image.")}</li>
            </ul>
            <Button className="mt-4" onClick={() => setHelpOpen(false)}>{t("Close")}</Button>
          </div>
        </div>
      ) : null}
    </main>
  );

  function updatePair(key: number, patch: Partial<PairSlot>) {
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

function FileSlot({ label, hint, file, accept, onFile }: { label: string; hint: string; file: File | null; accept: string; onFile: (file: File | null) => void }) {
  const t = useT();
  return (
    <div className="file-row">
      <div className="min-w-0">
        <div className="text-sm">{label}</div>
        <div className={file ? "truncate text-xs text-muted" : "text-xs leading-snug text-muted"}>{file ? file.name : hint}</div>
      </div>
      <label>
        <input className="sr-only" type="file" aria-label={label} accept={accept} onChange={(event) => { onFile(event.target.files?.[0] ?? null); event.target.value = ""; }} />
        <span className="inline-flex h-8 shrink-0 cursor-pointer items-center rounded-full bg-black/5 px-3 text-[13px]">{file ? t("Replace") : t("Choose")}</span>
      </label>
    </div>
  );
}

function NumberField({ label, hint, value, onChange }: { label: string; hint: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input value={value} inputMode="decimal" onChange={(event) => onChange(event.target.value)} />
      <span>{hint}</span>
    </label>
  );
}

function readParams(minHeight: string, buffer: string, searchLength: string, seedInset: string, bridge: string, minComponent: string): MeasureParams {
  return {
    minHeightM: parseDecimal(minHeight),
    bufferM: parseDecimal(buffer),
    searchLengthM: parseDecimal(searchLength),
    seedInsetM: parseDecimal(seedInset),
    bridgeRadiusM: parseDecimal(bridge),
    minComponentM2: parseDecimal(minComponent),
  };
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

function previewUrl(result: RunResult | null, pairFilter: "all" | number): MapImage | null {
  if (!result) return null;
  const preview = result.previews.find((item) => item.pair === (pairFilter === "all" ? result.previews[0]?.pair : pairFilter)) ?? result.previews[0];
  if (!preview) return null;
  const canvas = document.createElement("canvas");
  canvas.width = preview.width;
  canvas.height = preview.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const image = context.createImageData(preview.width, preview.height);
  image.data.set(preview.rgba);
  context.putImageData(image, 0, 0);
  return { url: canvas.toDataURL("image/png"), coordinates: preview.corners };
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
