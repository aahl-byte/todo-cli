import crypto from "node:crypto";
import type { Db } from "./db";

export interface User {
  handle: string;
  name: string | null;
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function newToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

export async function userForToken(db: Db, token: string | null | undefined): Promise<User | null> {
  if (!token) return null;
  const hash = hashToken(token);
  const [row] = await db.query(
    `select handle, name from users where token_hash = $1
     union all
     select u.handle, u.name from api_tokens t join users u on u.handle = t.handle where t.token_hash = $1
     limit 1`, [hash]);
  if (!row) return null;
  await db.query(
    "update api_tokens set last_used = now() where token_hash = $1 and (last_used is null or last_used < now() - interval '1 minute')",
    [hash]);
  return { handle: row.handle, name: row.name };
}

export const SESSION_COOKIE = "todo_session";
export const SESSION_DAYS = 90;

export interface BrowserUser extends User {
  session: string;
}

export async function startBrowserSession(db: Db, handle: string, loginToken: string): Promise<string | null> {
  if (!loginToken) return null;
  const [user] = await db.query("select handle from users where token_hash = $1 and ($2 = '' or handle = $2)", [hashToken(loginToken), handle]);
  if (!user) return null;
  const session = newToken();
  await db.query("delete from browser_sessions where expires < now()");
  await db.query("insert into browser_sessions (token_hash, handle, expires) values ($1, $2, now() + make_interval(days => $3))",
    [hashToken(session), user.handle, SESSION_DAYS]);
  return session;
}

export async function endBrowserSession(db: Db, session: string | null | undefined): Promise<void> {
  if (session) await db.query("delete from browser_sessions where token_hash = $1", [hashToken(session)]);
}

export async function userForSession(db: Db, session: string | null | undefined): Promise<BrowserUser | null> {
  if (!session) return null;
  const [row] = await db.query(
    `select s.id, u.handle, u.name from browser_sessions s join users u on u.handle = s.handle
      where s.token_hash = $1 and s.expires > now()`, [hashToken(session)]);
  return row ? { handle: row.handle, name: row.name, session: `browser-${row.id}` } : null;
}

/** The handle everyone the sign-in gate lets through acts as. Set it only where every request comes through leaf-gate or this machine. */
export const gateHandle = (): string | null => process.env.TODO_GATE_USER || null;

export async function userFromGate(db: Db, headers: Headers): Promise<BrowserUser | null> {
  if (!headers.get("x-leaf-gate-user")) return null;
  const [row] = await db.query("select handle, name from users where handle = $1", [gateHandle()]);
  return row ? { handle: row.handle, name: row.name, session: "leaf-gate" } : null;
}

export async function userForRequest(db: Db, req: Request): Promise<User | null> {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "");
  if (bearer) return userForToken(db, bearer[1].trim());
  const isWrite = req.method !== "GET" && req.method !== "HEAD";
  if (isWrite && !sameOrigin(req)) return null;
  return gateHandle() ? userFromGate(db, req.headers) : userForSession(db, sessionCookie(req));
}

function sessionCookie(req: Request): string | null {
  const found = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`).exec(req.headers.get("cookie") ?? "");
  return found ? decodeURIComponent(found[1]) : null;
}

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") === "same-origin";
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? new URL(req.url).host;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function addUser(db: Db, handle: string, name?: string, token: string = newToken()): Promise<string> {
  await db.query(
    `insert into users (handle, name, token_hash) values ($1, $2, $3)
     on conflict (handle) do update set token_hash = excluded.token_hash, name = coalesce(excluded.name, users.name)`,
    [handle, name ?? null, hashToken(token)]);
  await db.query("delete from browser_sessions where handle = $1", [handle]);
  return token;
}

export async function addProject(db: Db, key: string, name?: string): Promise<void> {
  await db.query("insert into projects (key, name) values ($1, $2) on conflict (key) do nothing", [key, name ?? key]);
}
