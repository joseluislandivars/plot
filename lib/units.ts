export type Unit = "m" | "ft";

// Geometry stays in the source CRS. Only distances and areas change units.
export function factor(unit: Unit, area = false) {
  const length = unit === "ft" ? 1 / 0.3048 : 1;
  return area ? length * length : length;
}

export function displayValue(value: number | null, unit: Unit, area = false) {
  return value == null ? null : value * factor(unit, area);
}

export function inputText(value: number, scale: number) {
  return Number.isFinite(value) ? String(Number((value * scale).toPrecision(8))) : "";
}

export function guidance(text: string, unit: Unit) {
  if (unit === "m") return text;
  return text.replace("3–5 m", "10–16 ft").replace("1–2 cm", "0.03–0.07 ft").replace("2–3 cm", "0.07–0.10 ft")
    .replace("0.05 m", "0.164 ft").replace("0,05 m", "0,164 ft");
}
