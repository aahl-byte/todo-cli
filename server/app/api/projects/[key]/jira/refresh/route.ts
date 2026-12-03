import { authed, json } from "@/lib/http";
import { refreshItem } from "@/lib/jira/sync";

/** The CLI asks, after a Jira ticket moves, for `{item_uid}`'s linked tickets to be re-read from Jira now. */
export async function POST(req: Request, ctx: { params: Promise<{ key: string }> }) {
  const a = await authed(req);
  if (a instanceof Response) return a;
  const { key } = await ctx.params;
  const [p] = await a.d.query("select 1 from projects where key = $1", [key]);
  if (!p) return json({ error: "no such project" }, 404);
  const body = await req.json().catch(() => null);
  if (typeof body?.item_uid !== "string" || !body.item_uid) return json({ error: "item_uid is required" }, 400);
  const [it] = await a.d.query("select 1 from items where project = $1 and uid = $2", [key, body.item_uid]);
  if (!it) return json({ error: "no such item" }, 404);
  try {
    return json(await refreshItem(a.d, key, body.item_uid));
  } catch (e) {
    return json({ error: (e as Error).message }, 502);
  }
}
