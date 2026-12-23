"use server";
import { revalidatePath } from "next/cache";
import type { ActionState } from "@/lib/action-helpers";
import { db } from "@/lib/db";
import type { SectionVerdict } from "@/lib/reviews/sections";
import { ReviewError, submitReview } from "@/lib/reviews/store";
import { requireUser } from "@/lib/session";

export async function sendReview(a: { project: string; itemUid: string; verdicts: SectionVerdict[] }): Promise<ActionState> {
  const { handle, session } = await requireUser();
  try {
    await submitReview(await db(), a.project, a.itemUid, { user: handle, session }, a.verdicts);
  } catch (e) {
    if (!(e instanceof ReviewError)) throw e;
    const reason = e.status === 409 ? "stale" : "refused";
    return { ok: false, reason, message: `Nothing was sent. ${e.message}`, at: Date.now() };
  }
  revalidatePath(`/p/${a.project}`, "layout");
  return { ok: true, at: Date.now() };
}
