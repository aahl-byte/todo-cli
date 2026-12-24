"use server";
// Form-driven writes: new requests, inbox reads, sign-in. The item
// page's writes live in item-actions.ts.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { applyOps, ProjectNotFound, type Op, type Result } from "@/lib/apply";
import { describe, safeNext, type ActionState } from "@/lib/action-helpers";
import { endBrowserSession, gateHandle, SESSION_COOKIE, SESSION_DAYS, startBrowserSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { markRead } from "@/lib/inbox";
import { TERMINAL } from "@/lib/model";
import * as build from "@/lib/ops-builder";
import { usualRepo } from "@/lib/repo-choices";
import { requireUser } from "@/lib/session";
import { repoChoices } from "@/lib/views";

export type { ActionState };

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

export async function requestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const project = str(fd, "project");
  const user = await requireUser();
  const d = await db();
  const app = str(fd, "app");
  const repo = str(fd, "repo").trim() || usualRepo(await repoChoices(d, project), app);
  let ops: Op[];
  try {
    ops = build.requestOps({ title: str(fd, "title"), type: str(fd, "type"), priority: str(fd, "priority"),
      description: str(fd, "description"), developer: str(fd, "developer"), qa_assignee: str(fd, "qa"),
      app, section: str(fd, "section"), repo, url: str(fd, "url") }, user.handle);
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  let results: Result[];
  try {
    results = await applyOps(d, project, ops, { handle: user.handle });
  } catch (e) {
    if (e instanceof ProjectNotFound) return { ok: false, message: "No such project." };
    throw e;
  }
  const state = describe(results);
  if (!state.ok) return state;
  const [row] = await d.query("select id from items where uid = $1 and project = $2", [ops[0].uid, project]);
  redirect(`/p/${project}/i/${row.id}`);
}

/** Archive every complete or cancelled item in the project, clearing them off the board. */
export async function clearShippedAction(fd: FormData): Promise<void> {
  const project = str(fd, "project");
  const user = await requireUser();
  const d = await db();
  const rows = await d.query(
    `select uid, versions from items where project = $1 and status = any($2)
       and coalesce((extra->>'archived')::boolean, false) = false`, [project, TERMINAL]);
  if (rows.length) {
    await applyOps(d, project, rows.map((r) => build.setOp("item", { uid: r.uid, versions: r.versions ?? {} }, { "extra.archived": true })),
                   { handle: user.handle });
  }
  revalidatePath(`/p/${project}`);
  redirect(safeNext(str(fd, "to") || `/p/${project}`));
}

export async function readAction(fd: FormData): Promise<void> {
  const user = await requireUser();
  await markRead(await db(), user.handle, [Number(fd.get("id"))]);
  redirect(safeNext(String(fd.get("to") || "/inbox")));
}

export async function loginAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  if (gateHandle()) return { ok: false, message: "This server has no sign-in of its own. Open it through leaf-gate." };
  const started = await startBrowserSession(await db(), str(fd, "handle").trim(), str(fd, "token").trim());
  if (!started) {
    return { ok: false, message: "That handle and token don't match." };
  }
  // Secure only over HTTPS: a browser drops a Secure cookie sent over plain
  // http (a LAN or Tailscale host), which would make sign-in silently fail.
  const proto = (await headers()).get("x-forwarded-proto") ?? "http";
  (await cookies()).set(SESSION_COOKIE, started, { httpOnly: true, sameSite: "lax", secure: proto.split(",")[0].trim() === "https",
                                         path: "/", maxAge: 60 * 60 * 24 * SESSION_DAYS });
  redirect(safeNext(str(fd, "next")));
}

export async function logoutAction(): Promise<void> {
  const jar = await cookies();
  await endBrowserSession(await db(), jar.get(SESSION_COOKIE)?.value);
  jar.delete(SESSION_COOKIE);
  redirect("/login");
}
