import { authed, json } from "@/lib/http";
import type { ProjectRoute } from "@/lib/reviews/route-helpers";
import { readRecords } from "@/lib/reviews/store";

export async function GET(req: Request, ctx: ProjectRoute) {
  const a = await authed(req);
  if (a instanceof Response) return a;
  const { key } = await ctx.params;
  const [p] = await a.d.query("select 1 from projects where key = $1", [key]);
  if (!p) return json({ error: "no such project" }, 404);
  return json(await readRecords(a.d, key));
}
