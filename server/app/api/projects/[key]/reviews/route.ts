import { authed, json } from "@/lib/http";
import { answerReview, reviewWrite, type ProjectRoute } from "@/lib/reviews/route-helpers";
import { itemReview, propose } from "@/lib/reviews/store";

export async function GET(req: Request, ctx: ProjectRoute) {
  const a = await authed(req);
  if (a instanceof Response) return a;
  const { key } = await ctx.params;
  const itemUid = new URL(req.url).searchParams.get("item");
  if (!itemUid) return json({ error: "item is required" }, 400);
  return answerReview(() => itemReview(a.d, key, itemUid));
}

export const POST = (req: Request, ctx: ProjectRoute) =>
  reviewWrite(req, ctx, async (d, project, itemUid, by, body) => ({ results: await propose(d, project, itemUid, by, body.sections) }));
