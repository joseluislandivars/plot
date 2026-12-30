
type Position = readonly number[];

export type AreaSummary = { acres: number; center: [number, number] };

const ACRES_PER_M2 = 1 / 4046.8564224;
export const ACRES_PER_HECTARE = 2.4710538147;

function polygonsOf(geometry: GeoJSON.Geometry | null | undefined): Position[][][] {
  if (!geometry) return [];
  if (geometry.type === "Polygon") return [geometry.coordinates as Position[][]];
  if (geometry.type === "MultiPolygon") return geometry.coordinates as Position[][][];
  if (geometry.type === "GeometryCollection") return geometry.geometries.flatMap(polygonsOf);
  return [];
}

/** Planar area and centroid of one outer ring in a local metre projection around its first corner. */
function ringStats(ring: readonly Position[]) {
  const points = ring.length > 1 && ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1] ? ring.slice(0, -1) : ring;
  if (points.length === 0) return null;
  const lng0 = points[0]![0]!;
  const lat0 = points[0]![1]!;
  const mx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const my = 110_540;
  const xy = points.map((point) => [(point[0]! - lng0) * mx, (point[1]! - lat0) * my] as const);
  const average = (): [number, number] => [
    lng0 + xy.reduce((sum, point) => sum + point[0], 0) / xy.length / mx,
    lat0 + xy.reduce((sum, point) => sum + point[1], 0) / xy.length / my,
  ];
  if (xy.length < 3) return { area: 0, center: average() };
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let index = 0; index < xy.length; index += 1) {
    const current = xy[index]!;
    const next = xy[(index + 1) % xy.length]!;
    const cross = current[0] * next[1] - next[0] * current[1];
    twiceArea += cross;
    cx += (current[0] + next[0]) * cross;
    cy += (current[1] + next[1]) * cross;
  }
  if (Math.abs(twiceArea) < 1e-9) return { area: 0, center: average() };
  return {
    area: Math.abs(twiceArea) / 2,
    center: [lng0 + cx / (3 * twiceArea) / mx, lat0 + cy / (3 * twiceArea) / my] as [number, number],
  };
}

/** Plot id from a map feature. Result features use "pair:plotId"; outlines use the plot index. */
function plotIdOf(feature: GeoJSON.Feature): string {
  const raw = feature.properties && "id" in feature.properties ? feature.properties.id : feature.id;
  const text = raw == null ? "" : String(raw);
  const colon = text.indexOf(":");
  return colon >= 0 ? text.slice(colon + 1) : text;
}

/** Keep one feature per plot so repeated measurement pairs do not inflate field area. */
export function uniquePlotFeatures(features: readonly GeoJSON.Feature[] | null | undefined): GeoJSON.Feature[] {
  if (!features?.length) return [];
  const seen = new Set<string>();
  const unique: GeoJSON.Feature[] = [];
  for (const feature of features) {
    const id = plotIdOf(feature);
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    unique.push(feature);
  }
  return unique;
}

/** Field area from plot outlines when present; otherwise unique result plots. Independent of pair count. */
export function summarizeFieldArea(
  outlines: readonly GeoJSON.Feature[] | null | undefined,
  resultPlots?: readonly GeoJSON.Feature[] | null,
): AreaSummary | null {
  if (outlines?.length) return summarizeAreas(outlines);
  return summarizeAreas(uniquePlotFeatures(resultPlots));
}

/** Total area (acres) and area-weighted center ([lon, lat]) of WGS84 polygon features, or null when there are none. */
export function summarizeAreas(features: readonly GeoJSON.Feature[] | null | undefined): AreaSummary | null {
  if (!features?.length) return null;
  let area = 0;
  let lng = 0;
  let lat = 0;
  let count = 0;
  const fallback: [number, number][] = [];
  for (const feature of features) {
    for (const polygon of polygonsOf(feature.geometry)) {
      const stats = polygon[0] ? ringStats(polygon[0]) : null;
      if (!stats) continue;
      count += 1;
      fallback.push(stats.center);
      area += stats.area;
      lng += stats.center[0] * stats.area;
      lat += stats.center[1] * stats.area;
    }
  }
  if (count === 0) return null;
  const center: [number, number] = area > 0
    ? [lng / area, lat / area]
    : [fallback.reduce((sum, point) => sum + point[0], 0) / count, fallback.reduce((sum, point) => sum + point[1], 0) / count];
  if (!center.every(Number.isFinite) || Math.abs(center[0]) > 180 || Math.abs(center[1]) > 90) return null;
  return { acres: area * ACRES_PER_M2, center };
}

/** "lat, lon" with 5 decimals and always a "." decimal point, so it pastes straight into maps and search boxes. */
export function formatCoordinates([lng, lat]: readonly [number, number]): string {
  const fixed = (value: number) => {
    const text = value.toFixed(5);
    return text === "-0.00000" ? "0.00000" : text;
  };
  return fixed(lat) + ", " + fixed(lng);
}

const NUMBER_LOCALES = { en: "en-US", es: "es-ES", pt: "pt-BR" } as const;

export function formatFieldArea(acres: number, locale: "en" | "es" | "pt", metric = locale !== "en"): string {
  const value = metric ? acres / ACRES_PER_HECTARE : acres;
  // Preserve small research plots without showing a nonzero area as zero.
  const digits = value >= 100 ? 0 : value >= 1 ? 1 : 3;
  const small = value > 0 && value < 0.001;
  return (small ? "<" : "") + (small ? 0.001 : value).toLocaleString(NUMBER_LOCALES[locale], { maximumFractionDigits: digits }) + (metric ? " ha" : " acres");
}
