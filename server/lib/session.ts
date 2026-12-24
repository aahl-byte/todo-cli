import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "./db";
import { gateHandle, SESSION_COOKIE, userForSession, userFromGate, type BrowserUser } from "./auth";

export async function currentUser(): Promise<BrowserUser | null> {
  if (gateHandle()) return userFromGate(await db(), await headers());
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return userForSession(await db(), token);
}

export async function requireUser(): Promise<BrowserUser> {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}
