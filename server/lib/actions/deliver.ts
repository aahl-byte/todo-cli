// Send one rendered Action. Mirrors todo/actions.py in the CLI.
import net from "node:net";
import { blockedAddress, pinnedFetch, systemLookup, type Resolved } from "../plugins/connections";
import { apiBase, sessionUrl } from "../watchtower";
import { INITIAL_PROMPT_MAX, type Request } from "./model";

export type Fetch = typeof fetch;

const TIMEOUT_MS = 15_000;
const IDLE_WAIT_MS = 90_000;
const IDLE_POLL_MS = 2_000;
const SNIPPET = 300;
const MAX_REDIRECTS = 5;
/** Headers a gateway or audit log on the far side would take as who is asking. */
const IDENTITY_HEADER = /^(x-remote-user|x-leaf-gate-.*|x-audit-.*)$/i;
/** Headers that stay behind when a redirect leaves the origin they were meant for. */
const CREDENTIAL_HEADER = /^(authorization|cookie|proxy-authorization)$/i;
/** Waits between sends while Watchtower can't see the session's input box yet. */
const INPUT_RETRY_MS = [1_000, 2_000, 3_000, 3_000, 3_000, 3_000];

/** What a run reports back: a line for the dev log, and details kept on the row. */
export interface Outcome { summary: string; detail: Record<string, unknown> }

export class DeliveryError extends Error {}

async function call(f: Fetch, method: string, url: string, headers: Record<string, string>, body: string | null) {
  let res: Response;
  try {
    res = await f(url, { method, headers, body: body ?? undefined, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new DeliveryError(`${method} ${url} failed: ${(e as Error).message}`);
  }
  const text = await res.text().catch(() => "");
  if (!res.ok) throw new DeliveryError(`${method} ${url} answered ${res.status}${text ? `: ${text.slice(0, SNIPPET)}` : ""}`);
  return { status: res.status, text };
}

async function callJson(f: Fetch, method: string, url: string, body?: unknown) {
  const { text } = await call(f, method, url, body === undefined ? {} : { "content-type": "application/json" },
    body === undefined ? null : JSON.stringify(body));
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new DeliveryError(`${method} ${url} didn't answer with JSON`);
  }
}

type Sleep = (ms: number) => Promise<unknown>;
export type Lookup = (host: string) => Promise<Resolved[]>;

/** The one address to connect to for `url`, refused when any address the name resolves to is on this host's own networks. */
async function publicAddress(url: URL, lookup: Lookup): Promise<Resolved> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new DeliveryError(`${url.href} isn't an http or https address`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let found: Resolved[];
  try {
    found = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await lookup(host);
  } catch {
    found = [];
  }
  if (!found.length) throw new DeliveryError(`${url.hostname} doesn't resolve`);
  if (found.some((a) => blockedAddress(a.address))) {
    throw new DeliveryError(`${url.hostname} isn't an address todo delivers to: loopback, private, link-local and tailnet addresses are refused`);
  }
  return found[0];
}

/** A rest Action's request: each hop checked and connected to the address checked, identity headers dropped. */
async function deliverRest(req: Extract<Request, { kind: "rest" }>, f: Fetch | undefined, lookup: Lookup): Promise<Outcome> {
  let headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !IDENTITY_HEADER.test(k)));
  let method = req.method;
  let body = req.body;
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    throw new DeliveryError(`${req.url} isn't a URL`);
  }
  for (let hop = 0; ; hop++) {
    const pin = await publicAddress(url, lookup);
    const via = f ?? pinnedFetch(pin);
    let res: Response;
    try {
      res = await via(url.href, { method, headers, body: body ?? undefined, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new DeliveryError(`${method} ${url.href} failed: ${(e as Error).message}`);
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (location) {
      await res.body?.cancel().catch(() => {});
      if (hop >= MAX_REDIRECTS) throw new DeliveryError(`${req.method} ${req.url} redirected more than ${MAX_REDIRECTS} times`);
      const next = new URL(location, url);
      if (next.origin !== url.origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !CREDENTIAL_HEADER.test(k)));
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = null;
        headers = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== "content-type"));
      }
      url = next;
      continue;
    }
    const text = await res.text().catch(() => "");
    if (!res.ok) throw new DeliveryError(`${method} ${url.href} answered ${res.status}${text ? `: ${text.slice(0, SNIPPET)}` : ""}`);
    return { summary: `${req.method} ${req.url} → ${res.status}`, detail: { status: res.status, body: text.slice(0, SNIPPET) } };
  }
}

/** Watchtower refuses (and sends nothing) until the input box is on screen. */
async function sendMessage(f: Fetch, base: string, id: string, text: string, sleep: Sleep) {
  for (const wait of [...INPUT_RETRY_MS, null]) {
    try {
      return await callJson(f, "POST", `${base}/api/sessions/${id}/message`, { text, from: "todo" });
    } catch (e) {
      if (wait === null || !(e instanceof DeliveryError) || !e.message.includes("input isn't visible")) throw e;
      await sleep(wait);
    }
  }
}

const fitsInitialPrompt = (p: string) => p.length <= INITIAL_PROMPT_MAX && !/[\u0000-\u001f]/.test(p);

/** Wait until a session that is starting or resuming is live and idle. */
async function waitIdle(f: Fetch, base: string, id: string, url: string, sleep: Sleep) {
  const deadline = Date.now() + IDLE_WAIT_MS;
  for (;;) {
    const s = await callJson(f, "GET", `${base}/api/sessions/${id}`);
    if (s.state !== "stopped" && s.status === "idle") return;
    if (s.status === "waiting") throw new DeliveryError(`session ${id} is waiting on ${s.waitingFor ?? "a person"}: ${url}`);
    if (Date.now() > deadline) throw new DeliveryError(`session ${id} never went idle: ${url}`);
    await sleep(IDLE_POLL_MS);
  }
}

/** Resume the newest stopped session of this name and send it the resume prompt; null when there's none or it won't come back. */
async function resumeStopped(f: Fetch, req: Extract<Request, { kind: "watchtower" }>, api: string, sessions: any[], sleep: Sleep): Promise<Outcome | null> {
  const prev = sessions.filter((s) => s?.name === req.name && s?.state === "stopped")
    .sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0))[0];
  if (!prev) return null;
  const url = sessionUrl(req.base, prev.id);
  try {
    await callJson(f, "POST", `${api}/api/sessions/${prev.id}/resume`);
    await waitIdle(f, api, prev.id, url, sleep);
  } catch (e) {
    if (e instanceof DeliveryError && /waiting on/.test(e.message)) throw e;
    return null;
  }
  const sent = await sendMessage(f, api, prev.id, req.resumePrompt!, sleep);
  return { summary: `resumed Watchtower session ${req.name} (${sent.delivered ?? "sent"}): ${url}`, detail: { session: prev.id, url } };
}

/** `f` stands in for the network in tests; without it a rest Action connects only to the address its check resolved. */
export async function deliver(req: Request, given?: Fetch, sleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
                              lookup: Lookup = systemLookup): Promise<Outcome> {
  if (req.kind === "rest") return deliverRest(req, given, lookup);
  const f = given ?? fetch;
  const api = apiBase(req.base);
  const { sessions = [] } = await callJson(f, "GET", `${api}/api/roster`);
  const live = sessions.find((s: any) => s?.name === req.name && s?.state === "active" && s?.managed);
  if (live) {
    const url = sessionUrl(req.base, live.id);
    const sent = await sendMessage(f, api, live.id, req.resumePrompt ?? req.prompt, sleep);
    return { summary: `sent to Watchtower session ${req.name} (${sent.delivered ?? "sent"}): ${url}`, detail: { session: live.id, url } };
  }
  if (req.resumePrompt !== undefined) {
    const resumed = await resumeStopped(f, req, api, sessions, sleep);
    if (resumed) return resumed;
  }
  const inline = fitsInitialPrompt(req.prompt);
  const started = await callJson(f, "POST", `${api}/api/sessions`, {
    dir: req.dir, name: req.name, ...(req.model ? { model: req.model } : {}), ...(inline ? { initialPrompt: req.prompt } : {}),
  });
  const url = sessionUrl(req.base, started.id);
  if (!inline) {
    await waitIdle(f, api, started.id, url, sleep);
    await sendMessage(f, api, started.id, req.prompt, sleep);
  }
  return { summary: `started Watchtower session ${req.name} in ${req.dir}: ${url}`, detail: { session: started.id, url } };
}
