"use client";

import { useEffect, useState } from "react";
import { useLocale, useT } from "@/components/locale";
import { formatCoordinates, formatFieldArea, type AreaSummary } from "@/lib/area-pill";

export function AreaPill({ label, summary, metric }: { metric: boolean; label: string; summary: AreaSummary }) {
  const t = useT();
  const locale = useLocale();
  const coordinates = formatCoordinates(summary.center);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(coordinates);
      setCopied(true);
    } catch {
      // Clipboard may be blocked; the coordinates stay selectable.
    }
  }
  return (
    <div className="area-pill glass">
      <span className="area-label">{label} · {formatFieldArea(summary.acres, locale, metric)}</span>
      <span className="area-coords">
        <span aria-hidden="true">·</span>
        <button
          type="button"
          className="coords-copy"
          title={copied ? t("Copied") : t("Copy coordinates")}
          aria-label={(copied ? t("Copied") : t("Copy coordinates")) + ": " + coordinates}
          onClick={() => void copy()}
        >{coordinates}</button>
        {copied ? <span className="coords-copied" role="status">{t("Copied")}</span> : null}
      </span>
    </div>
  );
}
