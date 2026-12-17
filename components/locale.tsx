"use client";

import { useEffect, useSyncExternalStore } from "react";
import { cn } from "@/lib/cn";
import { fill, getLocale, setLocale, subscribeLocale, translate, type Locale } from "@/lib/i18n";

export function useLocale(): Locale {
  return useSyncExternalStore(subscribeLocale, getLocale, () => "en");
}

export function useT() {
  const locale = useLocale();
  return (text: string) => translate(locale, text);
}

export function useFill() {
  const locale = useLocale();
  return (template: string, values: Record<string, string | number>) => fill(locale, template, values);
}

export function useDocumentLanguage() {
  const locale = useLocale();
  useEffect(() => {
    document.documentElement.lang = locale;
    const description = translate(
      locale,
      "Measure canopy length, width, area, and cover from a local orthomosaic and canopy height model. Files stay in this browser.",
    );
    document.querySelector('meta[name="description"]')?.setAttribute("content", description);
  }, [locale]);
}

export function LanguageToggle({ className }: { className?: string }) {
  const locale = useLocale();
  const t = useT();
  return (
    <div className={cn("flex h-8 shrink-0 items-center rounded-full bg-black/5 p-0.5 text-[11px] font-semibold", className)} role="group" aria-label={t("Language")}>
      {(["en", "es", "pt"] as const).map((id) => (
        <button
          key={id}
          type="button"
          aria-pressed={locale === id}
          className={cn("h-7 rounded-full px-2.5 uppercase", locale === id ? "bg-white text-ink shadow-sm" : "text-muted")}
          onClick={() => setLocale(id)}
        >
          {id}
        </button>
      ))}
    </div>
  );
}
