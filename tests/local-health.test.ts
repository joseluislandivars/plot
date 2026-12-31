import { expect, it } from "vitest";
import { version } from "../package.json";
import { GET } from "../app/api/local-health/route";

it("returns the local health payload without caching", async () => {
  const response = GET();
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({ ok: true, app: "Plot", version });
});
