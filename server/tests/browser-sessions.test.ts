import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as meGET } from "@/app/api/me/route";
import { addUser, startBrowserSession, userForSession } from "@/lib/auth";
import { addApiToken } from "@/lib/devices";
import { world, type World } from "./helpers";

const jar = new Map<string, string>();
const written: string[] = [];
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined),
    set: (k: string, v: string) => { written.push(k); jar.set(k, v); },
    delete: (k: string) => { written.push(k); jar.delete(k); },
  }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { loginAction, logoutAction } = await import("@/app/actions");
const { requireUser } = await import("@/lib/session");

let w: World;
beforeEach(async () => {
  w = await world();
  jar.clear();
  written.length = 0;
});

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
const login = (handle: string, token: string) => loginAction({ ok: true }, form({ handle, token, next: "/inbox" }));
const me = (headers: Record<string, string>) => meGET(new Request("http://x/api/me", { headers }));

describe("browser sessions", () => {
  it("sign-in stores a new session, never the login token", async () => {
    await expect(login("alice", w.tokens.alice)).rejects.toThrow("redirect /inbox");
    expect(jar.get("todo_session")).toMatch(/^[0-9a-f]{48}$/);
    expect(jar.get("todo_session")).not.toBe(w.tokens.alice);
    expect(await requireUser()).toMatchObject({ handle: "alice", session: expect.stringMatching(/^browser-\d+$/) });
  });

  it("sign-in refuses a CLI token and another person's token", async () => {
    const cli = await addApiToken(w.d, "alice", "laptop");
    expect(await login("alice", cli)).toMatchObject({ ok: false });
    expect(await login("bob", w.tokens.alice)).toMatchObject({ ok: false });
    expect(jar.size).toBe(0);
  });

  it("no token works as a session cookie, and no session works as a bearer token", async () => {
    const cli = await addApiToken(w.d, "alice", "laptop");
    for (const token of [cli, w.tokens.alice]) {
      expect((await me({ cookie: `todo_session=${token}` })).status).toBe(401);
      expect((await me({ authorization: `Bearer ${token}` })).status).toBe(200);
    }
    expect((await me({ cookie: `todo_session=${w.sessions.alice}` })).status).toBe(200);
    expect((await me({ authorization: `Bearer ${w.sessions.alice}` })).status).toBe(401);
  });

  it("never reads or writes the todo_token cookie", async () => {
    jar.set("todo_token", w.tokens.alice);
    expect((await me({ cookie: `todo_token=${w.tokens.alice}` })).status).toBe(401);
    await expect(requireUser()).rejects.toThrow("redirect /login");
    await expect(login("alice", w.tokens.alice)).rejects.toThrow("redirect /inbox");
    await expect(logoutAction()).rejects.toThrow("redirect /login");
    expect(new Set(written)).toEqual(new Set(["todo_session"]));
    expect(jar.get("todo_token")).toBe(w.tokens.alice);
  });

  it("ends on sign-out, on expiry and when the login token is replaced", async () => {
    jar.set("todo_session", w.sessions.alice);
    await expect(logoutAction()).rejects.toThrow("redirect /login");
    expect(await userForSession(w.d, w.sessions.alice)).toBeNull();

    await w.d.query("update browser_sessions set expires = now() - interval '1 second' where handle = 'bob'");
    expect(await userForSession(w.d, w.sessions.bob)).toBeNull();

    expect(await userForSession(w.d, w.sessions.carol)).toMatchObject({ handle: "carol" });
    const replaced = await addUser(w.d, "carol");
    expect(await userForSession(w.d, w.sessions.carol)).toBeNull();
    expect(await startBrowserSession(w.d, "carol", replaced)).toBeTruthy();
  });
});
