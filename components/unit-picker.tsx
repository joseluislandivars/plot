"use client";

import { ChevronDown } from "lucide-react";
import { useT } from "@/components/locale";
import type { Unit } from "@/lib/units";

export function UnitPicker({ unit, change }: { unit: Unit; change: (value: Unit) => void }) {
  const t = useT();
  return (
    <label className="flex items-center gap-2 px-4 pt-2 text-xs text-muted">
      {t("Units")}
      <span className="unit-picker">
        <span aria-hidden="true">{unit} · {unit}²</span>
        <ChevronDown aria-hidden="true" size={16} />
        <select aria-label={t("Units")} value={unit} onChange={event => change(event.target.value as Unit)}>
          <option value="ft">ft · ft² · acres</option>
          <option value="m">m · m² · ha</option>
        </select>
      </span>
    </label>
  );
}
