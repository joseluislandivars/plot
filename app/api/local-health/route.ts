import { version } from "@/package.json";

export function GET() {
  return Response.json(
    { ok: true, app: "Plot", version },
    { headers: { "Cache-Control": "no-store" } },
  );
}
