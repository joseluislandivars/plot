import { expect, test } from "vitest";
import { ES, PT, fill, translate } from "@/lib/i18n";

test("Spanish and Portuguese cover the same UI and preserve variables", () => {
  expect(Object.keys(PT).sort()).toEqual(Object.keys(ES).sort());
  const fields = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
  for (const key of Object.keys(ES)) {
    expect(translate("en", key)).toBe(key);
    for (const locale of ["es", "pt"] as const) {
      const label = translate(locale, key);
      expect(label.trim()).toBeTruthy();
      expect(fields(label), key).toEqual(fields(key));
    }
  }
  expect(fill("pt", "Median length {m} m", { m: 2 })).toContain("2 m");
});
