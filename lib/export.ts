import { displayValue, type Unit } from "@/lib/units";
import JSZip from "jszip";
import { prjText, type Crs } from "@/lib/crs";
import { isEmptyGeom, type Geom, type Position, type Ring } from "@/lib/geometry";
import type { ResultPlot } from "@/lib/run";

export type TableRow = {
  plot_id: string;
  row: number | null;
  col: number | null;
  field: string;
  mosaic: string;
  pair: number;
  chm: string;
  area_m2: number | null;
  canopy_cover_pct: number | null;
  plot_length_m: number | null;
  plot_width_m: number | null;
  flags: string;
  search_length_m: number;
  extra: Record<string, string | number | boolean | null>;
  plot: Geom;
  lengthLine: [Position, Position] | null;
};

const BASE = ["plot_id", "row", "col", "field", "mosaic", "area_m2", "canopy_cover_pct", "plot_length_m", "plot_width_m", "flags", "search_length_m", "pair", "chm"] as const;

export function rowsFrom(plots: ResultPlot[]): TableRow[] {
  return plots.map((plot) => {
    const extra: TableRow["extra"] = {};
    for (const [key, value] of Object.entries(plot.properties)) {
      if (key === "row" || key === "col") continue;
      let name = key;
      while (name === "pair" || name === "chm" || Object.hasOwn(extra, name)) name = "source_" + name;
      extra[name] = value;
    }
    return {
      plot_id: plot.id,
      row: plot.row,
      col: plot.col,
      field: plot.field,
      mosaic: plot.mosaic,
      pair: plot.pair + 1,
      chm: plot.chm,
      area_m2: plot.areaM2,
      canopy_cover_pct: plot.coverPct,
      plot_length_m: plot.lengthM,
      plot_width_m: plot.widthM,
      flags: plot.flags.join(";"),
      search_length_m: plot.searchLengthM,
      extra,
      plot: plot.plot,
      lengthLine: plot.lengthLine,
    };
  });
}

function column(name: string, unit: Unit) {
  return name.replace(/_m(2?)$/i, (_, square) => "_" + (name.endsWith("M" + square) ? unit.toUpperCase() : unit) + square);
}

export function extraKeys(rows: TableRow[], unit: Unit = "m") {
  const reserved = new Set(BASE.map(key => column(key, unit)));
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row.extra)) {
      if (seen.has(key) || reserved.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

export function csvText(rows: TableRow[], unit: Unit = "m") {
  const extras = extraKeys(rows, unit);
  const header = [...BASE.map(key => column(key, unit)), ...extras];
  const lines = [header.map(csvCell).join(",")];
  for (const row of rows) {
    const values = [
      row.plot_id,
      row.row,
      row.col,
      row.field,
      row.mosaic,
      num(displayValue(row.area_m2, unit, true), 4),
      num(row.canopy_cover_pct, 4),
      num(displayValue(row.plot_length_m, unit), 4),
      num(displayValue(row.plot_width_m, unit), 4),
      row.flags,
      num(displayValue(row.search_length_m, unit), 3),
      row.pair, row.chm,
      ...extras.map((key) => row.extra[key] ?? ""),
    ];
    lines.push(values.map(csvCell).join(","));
  }
  return `\uFEFF${lines.join("\n")}\n`;
}

export async function xlsxBlob(rows: TableRow[], unit: Unit = "m") {
  const extras = extraKeys(rows, unit);
  const header = [...BASE.map(key => column(key, unit)), ...extras];
  const body = rows.map((row) => [
    row.plot_id,
    row.row,
    row.col,
    row.field,
    row.mosaic,
    displayValue(row.area_m2, unit, true),
    row.canopy_cover_pct,
    displayValue(row.plot_length_m, unit),
    displayValue(row.plot_width_m, unit),
    row.flags,
    displayValue(row.search_length_m, unit),
    row.pair, row.chm,
    ...extras.map((key) => row.extra[key] ?? null),
  ]);
  const zip = new JSZip();
  zip.file("[Content_Types].xml", contentTypes());
  zip.folder("_rels")?.file(".rels", rootRels());
  const xl = zip.folder("xl");
  xl?.file("workbook.xml", workbook());
  xl?.folder("_rels")?.file("workbook.xml.rels", workbookRels());
  xl?.file("worksheets/sheet1.xml", sheetXml(header, body));
  return zip.generateAsync({ type: "blob" });
}

export function geojsonText(rows: TableRow[], crs: Crs, includeLines: boolean, unit: Unit = "m") {
  const features = rows.map((row) => ({
    type: "Feature",
    properties: propertiesOf(row, "plot", unit),
    geometry: row.plot,
  }));
  if (includeLines) {
    for (const row of rows) {
      if (!row.lengthLine) continue;
      features.push({
        type: "Feature",
        properties: propertiesOf(row, "length", unit),
        geometry: { type: "LineString", coordinates: row.lengthLine } as unknown as Geom,
      });
    }
  }
  return JSON.stringify(
    {
      type: "FeatureCollection",
      name: "plots",
      crs: crs.epsg ? { type: "name", properties: { name: `EPSG:${crs.epsg}` } } : undefined,
      features,
    },
    null,
    2,
  );
}

export async function shapefileZip(rows: TableRow[], crs: Crs, includeLines: boolean, unit: Unit = "m") {
  const prj = prjText(crs);
  const zip = new JSZip();
  addShape(zip, "plots", 5, rows.map((row) => ({ parts: ringsOf(row.plot), record: row })), prj, unit);
  if (includeLines) {
    const lines = rows.filter((row) => row.lengthLine);
    addShape(zip, "plots_len", 3, lines.map((row) => ({ parts: [row.lengthLine as Ring], record: row })), prj, unit);
  }
  return zip.generateAsync({ type: "blob" });
}

export function fileStem(field: string) {
  const cleaned = field.trim().replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "");
  return (cleaned || "plots").slice(0, 40);
}

function propertiesOf(row: TableRow, kind: string, unit: Unit) {
  return {
    ...row.extra,
    kind,
    plot_id: row.plot_id,
    row: row.row,
    col: row.col,
    field: row.field,
    mosaic: row.mosaic,
    pair: row.pair,
    chm: row.chm,
    [column("area_m2", unit)]: displayValue(row.area_m2, unit, true),
    canopy_cover_pct: row.canopy_cover_pct,
    [column("plot_length_m", unit)]: displayValue(row.plot_length_m, unit),
    [column("plot_width_m", unit)]: displayValue(row.plot_width_m, unit),
    flags: row.flags,
    [column("search_length_m", unit)]: displayValue(row.search_length_m, unit),
  };
}

function num(value: number | null, digits: number) {
  return value == null || !Number.isFinite(value) ? "" : value.toFixed(digits);
}

function csvCell(value: unknown) {
  if (value == null) return "";
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function ringsOf(geom: Geom): Ring[] {
  if (isEmptyGeom(geom)) return [];
  return geom.type === "Polygon" ? geom.coordinates : geom.coordinates.flat();
}

type ShapePart = { parts: Ring[]; record: TableRow };

function addShape(zip: JSZip, stem: string, shapeType: number, rows: ShapePart[], prj: string, unit: Unit) {
  const records = rows.map((row) => row.parts.filter((part) => part.length >= 2));
  const shp = writeShp(records, shapeType);
  const shx = writeShx(records, shapeType);
  const dbf = writeDbf(rows.map((row) => row.record), unit);
  zip.file(`${stem}.shp`, shp);
  zip.file(`${stem}.shx`, shx);
  zip.file(`${stem}.dbf`, dbf);
  zip.file(`${stem}.prj`, prj);
  zip.file(`${stem}.cpg`, "UTF-8");
}

function writeShp(records: Ring[][], shapeType: number) {
  const bodies = records.map((parts, index) => shapeRecord(parts, index + 1, shapeType));
  let words = 50;
  for (const body of bodies) words += body.length / 2;
  const header = shapeHeader(records.flat(2), shapeType, words);
  return concat([header, ...bodies]);
}

function writeShx(records: Ring[][], shapeType: number) {
  const header = shapeHeader(records.flat(2), shapeType, 50 + records.length * 4);
  const index = new Uint8Array(records.length * 8);
  const view = new DataView(index.buffer);
  let offset = 50;
  records.forEach((parts, i) => {
    const words = shapeRecord(parts, i + 1, shapeType).length / 2 - 4;
    view.setInt32(i * 8, offset, false);
    view.setInt32(i * 8 + 4, words, false);
    offset += words + 4;
  });
  return concat([header, index]);
}

function shapeHeader(points: Position[], shapeType: number, fileWords: number) {
  const header = new Uint8Array(100);
  const view = new DataView(header.buffer);
  view.setInt32(0, 9994, false);
  view.setInt32(24, fileWords, false);
  view.setInt32(28, 1000, true);
  view.setInt32(32, shapeType, true);
  const box = boxOf(points);
  view.setFloat64(36, box[0], true);
  view.setFloat64(44, box[1], true);
  view.setFloat64(52, box[2], true);
  view.setFloat64(60, box[3], true);
  return header;
}

function shapeRecord(parts: Ring[], number: number, shapeType: number) {
  const rings = parts.length ? parts : [[]];
  const points = rings.flat();
  const box = boxOf(points.length ? points : [[0, 0]]);
  const content = 4 + 32 + 4 + 4 + rings.length * 4 + points.length * 16;
  const record = new Uint8Array(8 + content);
  const view = new DataView(record.buffer);
  view.setInt32(0, number, false);
  view.setInt32(4, content / 2, false);
  view.setInt32(8, shapeType, true);
  view.setFloat64(12, box[0], true);
  view.setFloat64(20, box[1], true);
  view.setFloat64(28, box[2], true);
  view.setFloat64(36, box[3], true);
  view.setInt32(44, rings.length, true);
  view.setInt32(48, points.length, true);
  let partStart = 0;
  rings.forEach((ring, index) => {
    view.setInt32(52 + index * 4, partStart, true);
    partStart += ring.length;
  });
  let offset = 52 + rings.length * 4;
  for (const [x, y] of points) {
    view.setFloat64(offset, x, true);
    view.setFloat64(offset + 8, y, true);
    offset += 16;
  }
  return record;
}

const DBF_FIELDS = [
  { name: "PLOT_ID", type: "C", size: 32, dec: 0 },
  { name: "ROW", type: "N", size: 8, dec: 0 },
  { name: "COL", type: "N", size: 8, dec: 0 },
  { name: "FIELD", type: "C", size: 80, dec: 0 },
  { name: "MOSAIC", type: "C", size: 64, dec: 0 },
  { name: "AREA_M2", type: "N", size: 14, dec: 4 },
  { name: "COVER_PCT", type: "N", size: 8, dec: 2 },
  { name: "LENGTH_M", type: "N", size: 12, dec: 3 },
  { name: "WIDTH_M", type: "N", size: 12, dec: 3 },
  { name: "FLAGS", type: "C", size: 80, dec: 0 },
  { name: "SEARCH_M", type: "N", size: 12, dec: 3 },
  { name: "PAIR", type: "N", size: 8, dec: 0 },
  { name: "CHM", type: "C", size: 120, dec: 0 },
];

function writeDbf(rows: TableRow[], unit: Unit = "m") {
  const headerLength = 32 + DBF_FIELDS.length * 32 + 1;
  const recordLength = 1 + DBF_FIELDS.reduce((sum, field) => sum + field.size, 0);
  const file = new Uint8Array(headerLength + rows.length * recordLength + 1);
  const view = new DataView(file.buffer);
  const now = new Date();
  file[0] = 0x03;
  file[1] = now.getFullYear() - 1900;
  file[2] = now.getMonth() + 1;
  file[3] = now.getDate();
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerLength, true);
  view.setUint16(10, recordLength, true);
  file[29] = 0x57;
  DBF_FIELDS.forEach((field, index) => {
    const offset = 32 + index * 32;
    writeAscii(file, column(field.name, unit), offset, 11);
    file[offset + 11] = field.type.charCodeAt(0);
    file[offset + 16] = field.size;
    file[offset + 17] = field.dec;
  });
  file[headerLength - 1] = 0x0d;
  rows.forEach((row, index) => {
    const offset = headerLength + index * recordLength;
    file[offset] = 0x20;
    const values = [
      row.plot_id,
      row.row == null ? "" : String(row.row),
      row.col == null ? "" : String(row.col),
      row.field,
      row.mosaic,
      num(displayValue(row.area_m2, unit, true), 4),
      num(row.canopy_cover_pct, 2),
      num(displayValue(row.plot_length_m, unit), 3),
      num(displayValue(row.plot_width_m, unit), 3),
      row.flags,
      num(displayValue(row.search_length_m, unit), 3),
      String(row.pair), row.chm,
    ];
    let cursor = offset + 1;
    DBF_FIELDS.forEach((field, fieldIndex) => {
      writeField(file, values[fieldIndex], cursor, field.size, field.type === "N");
      cursor += field.size;
    });
  });
  file[file.length - 1] = 0x1a;
  return file;
}

function writeAscii(target: Uint8Array, text: string, offset: number, size: number) {
  for (let i = 0; i < size; i++) target[offset + i] = i < text.length ? text.charCodeAt(i) & 0x7f : 0;
}

function writeField(target: Uint8Array, text: string, offset: number, size: number, numeric: boolean) {
  target.fill(0x20, offset, offset + size);
  const bytes = new TextEncoder().encode(text);
  const clipped = bytes.length > size ? bytes.slice(0, size) : bytes;
  const start = numeric ? offset + (size - clipped.length) : offset;
  target.set(clipped, start);
}

function boxOf(points: Position[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX)) return [0, 0, 0, 0];
  return [minX, minY, maxX, maxY];
}

function concat(parts: Uint8Array[]) {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function sheetXml(header: string[], rows: unknown[][]) {
  const all = [header, ...rows];
  const body = all
    .map((row, rowIndex) => {
      const cells = row
        .map((value, column) => cellXml(column, rowIndex + 1, value))
        .filter(Boolean)
        .join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

function cellXml(column: number, row: number, value: unknown) {
  if (value == null || value === "") return "";
  const ref = `${columnName(column)}${row}`;
  if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t>${xml(String(value))}</t></is></c>`;
}

function columnName(index: number) {
  let name = "";
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function xml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function contentTypes() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;
}

function rootRels() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
}

function workbook() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Plots" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;
}

function workbookRels() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;
}
