import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as meGET } from "@/app/api/me/route";
import { userForRequest } from "@/lib/auth";
import { addApiToken } from "@/lib/devices";
import { world, type World } from "./helpers";

const jar = new Map<string, string>();
let sent = new Headers();
vi.mock("next/headers", () => ({
  headers: async () => sent,
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined),
    set: (k: string, v: string) => jar.set(k, v),
    delete: (k: string) => jar.delete(k),
  }),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { loginAction } = await import("@/app/actions");
const { requireUser } = await import("@/lib/session");

const GATE = { "x-leaf-gate-user": "Someone" };
let w: World;
beforeEach(async () => {
  w = await world();
  jar.clear();
  sent = new Headers();
  vi.stubEnv("TODO_GATE_USER", "alice");
});
afterEach(() => vi.unstubAllEnvs());

const me = async (headers: Record<string, string>) => (await meGET(new Request("http://x/api/me", { headers }))).status;

describe("sign-in through leaf-gate", () => {
  it("whoever the gate lets through is the server's user, with no login", async () => {
    sent = new Headers(GATE);
    expect(await requireUser()).toEqual({ handle: "alice", name: null, session: "leaf-gate" });
    expect(await me(GATE)).toBe(200);
  });

  it("a request the gate didn't sign in is nobody, on pages and on the API", async () => {
    await expect(requireUser()).rejects.toThrow("redirect /login");
    expect(await me({})).toBe(401);
  });

  it("login tokens and older browser sessions no longer sign anyone in", async () => {
    const fd = new FormData();
    fd.set("handle", "alice");
    fd.set("token", w.tokens.alice);
    expect(await loginAction({ ok: true }, fd)).toMatchObject({ ok: false, message: expect.stringContaining("leaf-gate") });
    jar.set("todo_session", w.sessions.alice);
    await expect(requireUser()).rejects.toThrow("redirect /login");
    expect(await me({ cookie: `todo_session=${w.sessions.alice}` })).toBe(401);
  });

  it("command lines keep their own tokens", async () => {
    expect(await me({ authorization: `Bearer ${await addApiToken(w.d, "bob", "laptop")}` })).toBe(200);
    expect(await me({ authorization: "Bearer nonsense", ...GATE })).toBe(401);
  });

  it("another site can't write through the reader's gate sign-in", async () => {
    const write = (origin: string) => userForRequest(w.d, new Request("http://todo.test/api/x", { method: "POST", headers: { ...GATE, host: "todo.test", origin } }));
    expect(await write("http://evil.test")).toBeNull();
    expect(await write("http://todo.test")).toMatchObject({ handle: "alice" });
  });

  it("without TODO_GATE_USER the header means nothing", async () => {
    vi.stubEnv("TODO_GATE_USER", "");
    sent = new Headers(GATE);
    await expect(requireUser()).rejects.toThrow("redirect /login");
    expect(await me(GATE)).toBe(401);
  });
});
