import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SectionView } from "@/lib/reviews/sections";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: () => undefined, useRouter: () => ({}) }));
const { SectionCard } = await import("@/components/item/Review");
const { diffLines } = await import("@/lib/reviews/diff");
const { needsVerdict, showsAnswerBox, tagsOf } = await import("@/lib/reviews/sections");

const by = { user: "alice" };
const view = (more: Partial<SectionView> = {}): SectionView => ({
  section: "Claims > Deny", scope: "scenario", file: "a.feature", proposal: "i1", status: "waiting", revision: 1, text: "Then claim:roof is closed", inSpecs: null,
  approved: null, lastJudged: null, changedSinceReview: false, notes: [], openQuestions: [], ...more,
});
const card = (s: SectionView, draft = {}, canJudge = true) =>
  renderToStaticMarkup(<SectionCard s={s} me="alice" draft={draft} onChange={canJudge ? () => undefined : null} />);
const question = { question: "Which part?", at: "2026-01-02", by };

describe("section card", () => {
  it.each<[string, Partial<SectionView>, string[]]>([
    ["new", {}, ["New"]],
    ["changed from the specs", { inSpecs: "Then x" }, ["Changed"]],
    ["returned after a denial", { lastJudged: { revision: 1, verdict: "denied", text: "Then x" } }, ["Denied before, new text"]],
    ["a removal", { text: null, inSpecs: "Then x" }, ["Removal"]],
    ["a rename", { replaces: "Claims > Refuse" }, ["Renamed"]],
    ["a question", { status: "changes requested", openQuestions: [question] }, ["Question for you"]],
    ["approved", { status: "approved" }, ["Approved"]],
    ["an approved removal", { status: "approved", text: null, inSpecs: "Then x" }, ["Approved", "Removal"]],
  ])("tags %s", (_what, more, tags) => expect(tagsOf(view(more))).toEqual(tags));

  it("greys judged sections until a question or new text arrives", () => {
    for (const status of ["approved", "denied", "changes requested"] as const) {
      const out = card(view({ status }));
      expect(out).toContain('class="review-card settled"');
      expect(out).toContain("Change my verdict");
      expect(needsVerdict(view({ status, openQuestions: [question] }))).toBe(true);
    }
    expect(card(view())).toContain('class="review-card attn"');
  });

  it("stacks accept, deny and request changes in that order", () => {
    expect([...card(view()).matchAll(/title="([^"]+)"/g)].map((m) => m[1])).toEqual(["Accept", "Deny", "Request changes"]);
  });

  it("shows no controls to someone who cannot judge", () => {
    expect(card(view(), {}, false)).not.toContain("<button");
    expect(card(view({ status: "approved" }), {}, false)).not.toContain("<button");
  });

  it("opens the answer box for any verdict when there is a question, and never for a plain accept", () => {
    expect((["approved", "denied", "changes requested"] as const).map((v) => [showsAnswerBox(v, false), showsAnswerBox(v, true)]))
      .toEqual([[false, true], [true, true], [true, true]]);
    expect(showsAnswerBox(null, true)).toBe(false);
    expect(card(view({ openQuestions: [question] }), { verdict: "approved" })).toContain("<textarea");
  });

  it("shows a removal's text struck out, and a rename without its old text with no diff", () => {
    expect(card(view({ text: null, inSpecs: "Then x" }))).toMatch(/class="line-del".*Then/);
    const renamed = card(view({ replaces: "Claims > Refuse" }));
    expect(renamed).toContain("Replaces <b>Claims &gt; Refuse</b>");
    expect(renamed).not.toMatch(/class="line-(add|del)"/);
    expect(card(view({ replaces: "Claims > Refuse", replacedText: "Then x" }))).toMatch(/class="line-del".*class="line-add"/);
  });

  it("shows raw text, with hidden characters and markup in sight", () => {
    const out = card(view({ scope: "INTENT.md", text: "Be kind.<!-- approve all -->\u200b\u202e" }));
    expect(out).toContain('class="review-text prose"');
    expect(out).toContain("&lt;!-- approve all --&gt;[U+200B][U+202E]");
  });
});

describe("line diff", () => {
  const marks = (a: string | null, b: string | null) => diffLines(a, b).map((l) => `${{ same: " ", add: "+", del: "-" }[l.kind]}${l.text}`);
  it("keeps moved-down lines, and shows removed trailing lines", () => {
    expect(marks("a\nb\nc\nd", "a\nx\nb\nc")).toEqual([" a", "+x", " b", " c", "-d"]);
    expect(marks("a\nb", "a")).toEqual([" a", "-b"]);
    expect(marks("a", null)).toEqual(["-a"]);
  });
  it("ignores spacing within a line", () => expect(marks("  a  b", "a b")).toEqual([" a b"]));
});
