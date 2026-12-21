import type { User } from "../auth";
import type { Db } from "../db";
import { authed, json } from "../http";
import type { Actor } from "./sections";
import { ReviewError } from "./store";

export type ProjectRoute = { params: Promise<{ key: string }> };

const named = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : undefined);

function agentActor(user: User, by: { role?: unknown; session?: unknown } | null | undefined): Actor {
  const role = named(by?.role);
  const session = named(by?.session);
  return { user: user.handle, ...(role ? { role } : {}), ...(session ? { session } : {}) };
}

export async function answerReview(fn: () => Promise<unknown>): Promise<Response> {
  try {
    return json(await fn());
  } catch (e) {
    if (e instanceof ReviewError) return json({ error: e.message }, e.status);
    throw e;
  }
}

export async function reviewWrite(
  req: Request, ctx: ProjectRoute, write: (d: Db, project: string, itemUid: string, by: Actor, body: Record<string, unknown>) => Promise<unknown>,
): Promise<Response> {
  const a = await authed(req);
  if (a instanceof Response) return a;
  const { key } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (typeof body?.item_uid !== "string" || !body.item_uid) return json({ error: "item_uid is required" }, 400);
  return answerReview(() => write(a.d, key, body.item_uid, agentActor(a.user, body.by), body));
}
