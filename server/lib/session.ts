import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "./db";
import { SESSION_COOKIE, userForSession, type BrowserUser } from "./auth";

export async function currentUser(): Promise<BrowserUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return userForSession(await db(), token);
}

export async function requireUser(): Promise<BrowserUser> {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}
