import { name, version } from "@/package.json";

export function GET() {
  return Response.json(
    { ok: true, app: name, version },
    { headers: { "Cache-Control": "no-store" } },
  );
}
