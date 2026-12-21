import { beforeEach, describe, expect, it, vi } from "vitest";
import { addApiToken } from "@/lib/devices";
import { inbox, settled } from "@/lib/inbox";
import type { ProposedSection, SectionRecord, SectionVerdict, SectionView } from "@/lib/reviews/sections";
import { item, world, type World } from "./helpers";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined) }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));

const { sendReview } = await import("@/app/review-actions");
const reviews = await import("@/app/api/projects/[key]/reviews/route");
const records = await import("@/app/api/projects/[key]/reviews/records/route");
const question = await import("@/app/api/projects/[key]/reviews/question/route");
const withdrawal = await import("@/app/api/projects/[key]/reviews/withdraw/route");
const changes = await import("@/app/api/projects/[key]/changes/route");

const DENY = "Claims > Deny a claim";
const ESCALATE = "Claims > Escalate a claim";
let w: World;
let cliToken: string;

beforeEach(async () => {
  w = await world();
  await w.apply("alice", item("i1"), item("i2"));
  await w.d.query("update projects set reviewers = '{alice}' where key = 'p'");
  cliToken = await addApiToken(w.d, "alice", "agent");
  jar.clear();
  jar.set("todo_session", w.sessions.alice);
});

const ctx = { params: Promise.resolve({ key: "p" }) };
const call = (path: string, body?: unknown) => new Request(`http://x/api/projects/p/${path}`, {
  method: body ? "POST" : "GET", headers: { authorization: `Bearer ${cliToken}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
});
const section = (name: string, text: string | null, more: Partial<ProposedSection> = {}): ProposedSection =>
  ({ section: name, scope: "scenario", file: "specs/claims.feature", text, inSpecs: null, ...more });

const send = (item_uid: string, sections: unknown) => reviews.POST(call("reviews", { item_uid, sections, by: { role: "planner", session: "s1" } }), ctx);
async function propose(itemUid: string, ...sections: ProposedSection[]): Promise<string[]> {
  const body = await (await send(itemUid, sections)).json();
  return body.results.map((r: { outcome: string; section: string }) => `${r.outcome}: ${r.section}`);
}
async function view(itemUid = "i1"): Promise<Record<string, SectionView>> {
  const { sections } = await (await reviews.GET(call(`reviews?item=${itemUid}`), ctx)).json();
  return Object.fromEntries(sections.map((s: SectionView) => [s.section, s]));
}
const read = async (): Promise<SectionRecord[]> => (await records.GET(call("reviews/records"), ctx)).json();
const judge = (...verdicts: SectionVerdict[]) => sendReview({ project: "p", itemUid: "i1", verdicts });
const ask = (body: object) => question.POST(call("reviews/question", { item_uid: "i1", ...body }), ctx);
const withdraw = (name: string) => withdrawal.POST(call("reviews/withdraw", { item_uid: "i1", section: name }), ctx);

describe("proposing", () => {
  it("records each section as waiting, with who proposed it, in the engine's record shape", async () => {
    expect(await propose("i1", section(DENY, "Then it is denied"))).toEqual([`waiting: ${DENY}`]);
    expect(await read()).toEqual([{
      section: DENY, scope: "scenario", file: "specs/claims.feature", notes: [],
      revisions: [{ revision: 1, proposal: "i1", text: "Then it is denied", inSpecs: null, at: expect.any(String),
        by: { user: "alice", role: "planner", session: "s1" }, judgement: null }],
    }]);
  });

  it("treats spacing and line breaks as the same text, but not a step joined onto a comment", async () => {
    await propose("i1", section(DENY, "# why\nThen it is denied"));
    expect(await propose("i1", section(DENY, "\t# why\n\n  Then it  is\ndenied"))).toEqual([`already waiting: ${DENY}`]);
    expect(await propose("i1", section(DENY, "# why Then it is denied"))).toEqual([`waiting: ${DENY}`]);
  });

  it("skips text that is in the specs or approved", async () => {
    expect(await propose("i1", section(DENY, "Then x", { inSpecs: "Then  x" }))).toEqual([`unchanged: ${DENY}`]);
    await propose("i1", section(DENY, "Then y", { inSpecs: "Then x" }));
    await judge({ section: DENY, revision: 1, verdict: "approved" });
    expect(await propose("i1", section(DENY, "Then y", { inSpecs: "Then x" }))).toEqual([`unchanged: ${DENY}`]);
  });

  it("refuses the same text after changes were requested, and then records nothing at all", async () => {
    await propose("i1", section(DENY, "Then x"));
    await judge({ section: DENY, revision: 1, verdict: "changes requested", note: "Name the status" });
    expect(await propose("i1", section(DENY, "Then  x"), section(ESCALATE, "Then z"))).toEqual([`refused: ${DENY}`, `waiting: ${ESCALATE}`]);
    expect(Object.keys(await view())).toEqual([DENY]);
  });

  it("denies a denied text again without asking the reviewer", async () => {
    await propose("i1", section(DENY, "Then x"));
    await judge({ section: DENY, revision: 1, verdict: "denied" });
    await propose("i1", section(DENY, "Then y"));
    expect(await propose("i1", section(DENY, "Then x"))).toEqual([`denied: ${DENY}`]);
    const [record] = await read();
    expect(record.revisions.at(-1)!.judgement).toMatchObject({ verdict: "denied", repeatsDenied: true });
  });

  it("keeps an open section in the item that proposed it", async () => {
    await propose("i1", section(DENY, "Then x"));
    expect(await propose("i2", section(DENY, "Then y"))).toEqual([`refused: ${DENY}`]);
  });

  it("carries unchanged scenarios over when their feature gets a new title", async () => {
    const title = section("Warranty (description)", "Feature: Warranty", { scope: "specs/claims.feature (description)", replaces: "Claims (description)", replacedText: "Feature: Claims" });
    const moved = (text: string) => section("Warranty > Deny a claim", text, { replaces: DENY, replacedText: "Then x" });
    expect(await propose("i1", title, moved("Then x"))).toEqual(["waiting: Warranty (description)", "unchanged: Warranty > Deny a claim"]);
    expect(Object.keys(await view())).toEqual(["Warranty (description)"]);
    expect(await propose("i1", title, moved("Then y"))).toEqual(["already waiting: Warranty (description)", "waiting: Warranty > Deny a claim"]);
  });

  it("shows a scenario approved under the old title as approved once the new title is", async () => {
    await propose("i1", section(DENY, "Then x"));
    await judge({ section: DENY, revision: 1, verdict: "approved" });
    await propose("i1", section("Warranty > Deny a claim", "Then x"));
    await propose("i1", section("Warranty (description)", "Feature: Warranty", { replaces: "Claims (description)", replacedText: "Feature: Claims" }));
    expect((await view())["Warranty > Deny a claim"].status).toBe("waiting");
    await judge({ section: "Warranty (description)", revision: 1, verdict: "approved" });
    expect((await view())["Warranty > Deny a claim"].status).toBe("approved");
  });

  it.each([
    ["no sections", []],
    ["a section twice", [section(DENY, "a"), section(DENY, "b")]],
    ["removing what the specs lack", [section(DENY, null)]],
    ["replacedText without replaces", [section(DENY, "a", { replacedText: "b" })]],
    ["text that is not text", [{ ...section(DENY, "a"), text: 3 }]],
  ])("rejects %s", async (_what, sections) => {
    expect((await send("i1", sections)).status).toBe(400);
    expect(await read()).toEqual([]);
  });
});

describe("submitting a review", () => {
  beforeEach(() => propose("i1", section(DENY, "Then x"), section(ESCALATE, "Then z")));

  it("records every verdict together and leaves unmarked sections waiting", async () => {
    expect(await judge({ section: DENY, revision: 1, verdict: "changes requested", note: " Name it " })).toMatchObject({ ok: true });
    const sections = await view();
    expect([sections[DENY].status, sections[ESCALATE].status]).toEqual(["changes requested", "waiting"]);
    const record = (await read()).find((r) => r.section === DENY)!;
    expect(record.revisions[0].judgement).toEqual({ verdict: "changes requested", at: expect.any(String), by: { user: "alice", session: expect.stringMatching(/^browser-/) } });
    expect(record.notes).toMatchObject([{ note: 1, revision: 1, text: "Name it", questions: [] }]);
  });

  it("records nothing when any revision is out of date", async () => {
    await propose("i1", section(DENY, "Then y"));
    const result = await judge({ section: ESCALATE, revision: 1, verdict: "approved" }, { section: DENY, revision: 1, verdict: "approved" });
    expect(result).toMatchObject({ ok: false, reason: "stale", message: expect.stringContaining(DENY) });
    expect(Object.values(await view()).map((s) => s.status)).toEqual(["waiting", "waiting"]);
  });

  it("needs a note to request changes", async () => {
    expect(await judge({ section: DENY, revision: 1, verdict: "changes requested", note: "  " })).toMatchObject({ ok: false, message: expect.stringContaining("needs a note") });
  });

  it("refuses someone who is not a reviewer, and everyone when none is set", async () => {
    jar.set("todo_session", w.sessions.bob);
    expect(await judge({ section: DENY, revision: 1, verdict: "approved" })).toMatchObject({ ok: false, reason: "refused" });
    await w.d.query("update projects set reviewers = '{}'");
    jar.set("todo_session", w.sessions.alice);
    expect(await judge({ section: DENY, revision: 1, verdict: "approved" })).toMatchObject({ ok: false, reason: "refused" });
    expect((await view())[DENY].status).toBe("waiting");
  });

  it("refuses the reviewer's own CLI and login tokens in either cookie", async () => {
    for (const token of [cliToken, w.tokens.alice]) {
      jar.clear();
      jar.set("todo_session", token);
      jar.set("todo_token", token);
      await expect(judge({ section: DENY, revision: 1, verdict: "approved" })).rejects.toThrow("redirect /login");
    }
    expect((await view())[DENY].status).toBe("waiting");
  });

  it("lets the reviewer change a verdict, and the latest one counts", async () => {
    await judge({ section: DENY, revision: 1, verdict: "approved" });
    await judge({ section: DENY, revision: 1, verdict: "denied" });
    expect((await view())[DENY]).toMatchObject({ status: "denied", approved: null });
  });
});

describe("questions and withdrawal", () => {
  beforeEach(async () => {
    await propose("i1", section(DENY, "Then x"));
    await judge({ section: DENY, revision: 1, verdict: "changes requested", note: "Name it" });
  });

  it("a question is open until the next verdict on its section", async () => {
    expect(await (await ask({ section: DENY, question: "Which status?" })).json()).toEqual({ note: 1 });
    expect((await view())[DENY].openQuestions).toMatchObject([{ question: "Which status?" }]);
    await new Promise((r) => setTimeout(r, 2));
    await judge({ section: DENY, revision: 1, verdict: "approved", note: "Denied" });
    expect((await view())[DENY]).toMatchObject({ status: "approved", openQuestions: [], notes: [{ questions: [{ question: "Which status?" }] }, { text: "Denied" }] });
  });

  it("a question needs a note that exists", async () => {
    expect((await ask({ section: DENY, note: 2, question: "?" })).status).toBe(400);
    expect((await ask({ section: ESCALATE, question: "?" })).status).toBe(404);
  });

  it("withdrawing a waiting revision brings the earlier verdict and note back, and its number is not used again", async () => {
    await propose("i1", section(DENY, "Then y"));
    expect(await (await withdraw(DENY)).json()).toEqual({ withdrew: 2, status: "changes requested" });
    expect((await view())[DENY]).toMatchObject({ status: "changes requested", revision: 1, notes: [{ text: "Name it" }] });
    await propose("i1", section(DENY, "Then z"));
    expect((await view())[DENY].revision).toBe(3);
  });

  it("refuses to withdraw a judged section", async () => {
    expect((await withdraw(DENY)).status).toBe(409);
    expect((await view())[DENY].status).toBe("changes requested");
  });

  it("a section withdrawn before any verdict leaves the records", async () => {
    await propose("i1", section(ESCALATE, "Then z"));
    await withdraw(ESCALATE);
    expect((await read()).map((r) => r.section)).toEqual([DENY]);
  });
});

describe("around the review", () => {
  it("tells open pages and the reviewer's inbox once, and settles when judged", async () => {
    const seq = async () => (await (await changes.GET(call("changes?since=0"), ctx)).json()).review_seq;
    const before = await seq();
    await propose("i1", section(DENY, "Then x"));
    await propose("i1", section(ESCALATE, "Then z"));
    expect(await seq()).toBe(before + 2);
    const notices = async () => (await inbox(w.d, "alice")).notifications.filter((n: any) => n.kind === "review");
    expect((await notices()).map(settled)).toEqual([false]);
    await judge({ section: DENY, revision: 1, verdict: "approved" }, { section: ESCALATE, revision: 1, verdict: "denied" });
    expect((await notices()).map(settled)).toEqual([true]);
  });

  it("the sync API can neither write reviews nor see them in its feed", async () => {
    await propose("i1", section(DENY, "Then x"));
    for (const entity of ["review", "review_verdicts"]) {
      const r = await w.one("alice", { op: "create", entity: entity as never, uid: "r1", item_uid: "i1", data: {} });
      expect(r).toMatchObject({ status: "rejected", reason: "bad-entity" });
    }
    const feed = await (await changes.GET(call("changes?since=0&docs=1"), ctx)).json();
    expect(new Set(feed.changes.map((c: any) => c.entity))).toEqual(new Set(["item"]));
  });

  it("answers 401 without a token and 404 for a project that does not exist", async () => {
    expect((await records.GET(new Request("http://x/"), ctx)).status).toBe(401);
    expect((await records.GET(call("reviews/records"), { params: Promise.resolve({ key: "nope" }) })).status).toBe(404);
  });
});
