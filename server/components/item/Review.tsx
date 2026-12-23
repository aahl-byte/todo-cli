"use client";
import { useEffect, useState } from "react";
import { sendReview } from "@/app/review-actions";
import { diffLines, type DiffLine } from "@/lib/reviews/diff";
import { needsVerdict, showsAnswerBox, tagsOf, textBefore, type SectionView, type Verdict } from "@/lib/reviews/sections";
import type { ItemReview } from "@/lib/reviews/store";
import { useReadOnly } from "../ReadOnly";
import { report, type Ctx } from "./ItemView";

export interface Draft {
  verdict?: Verdict | null;
  note?: string;
  open?: boolean;
}
type Drafts = Record<string, Draft>;

const CHOICES: { verdict: Verdict; label: string; tone: string; icon: string }[] = [
  { verdict: "approved", label: "Accept", tone: "accept", icon: "M5 12.5l4.5 4.5L19 7.5" },
  { verdict: "denied", label: "Deny", tone: "deny", icon: "M6 6l12 12M18 6L6 18" },
  { verdict: "changes requested", label: "Request changes", tone: "changes", icon: "M4 20l1-4L16 5l3 3L8 19zM13.5 7.5l3 3" },
];

const OUTCOMES: { verdict: Verdict; heading: string }[] = [
  { verdict: "approved", heading: "Approved, ready to build" },
  { verdict: "changes requested", heading: "Sent back to the planner with your notes" },
  { verdict: "denied", heading: "Denied, the specs keep their current text" },
];

const TONES: Record<string, string> = {
  New: "new", Changed: "changed", Renamed: "changed", Removal: "denied", "Question for you": "question",
  "Denied before, new text": "denied", Approved: "approved", Denied: "denied", "Changes requested": "changed",
};

export const draftKey = (s: SectionView): string => `${s.section}\n${s.revision}`;

export const reviewCount = (review: ItemReview): number => review.sections.filter(needsVerdict).length;

export function Review({ review, ctx }: { review: ItemReview; ctx: Ctx }) {
  const readOnly = useReadOnly();
  const canJudge = !readOnly && review.reviewers.includes(ctx.me);
  const [drafts, setDrafts] = useDrafts(`todo:review:${ctx.project}:${ctx.itemUid}`);
  const [sent, setSent] = useState<{ judged: { section: string; verdict: Verdict }[]; waiting: string[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const draftOf = (s: SectionView): Draft => drafts[draftKey(s)] ?? {};
  const change = (s: SectionView, next: Draft) => setDrafts({ ...drafts, [draftKey(s)]: { ...draftOf(s), ...next } });
  const toJudge = review.sections.filter((s) => needsVerdict(s) || draftOf(s).open);
  const marked = toJudge.filter((s) => draftOf(s).verdict);
  const missingNote = marked.find((s) => draftOf(s).verdict === "changes requested" && !draftOf(s).note?.trim());

  const submit = async () => {
    setBusy(true);
    const verdicts = marked.map((s) => {
      const { verdict, note } = draftOf(s);
      const said = showsAnswerBox(verdict, s.openQuestions.length > 0) ? note?.trim() : "";
      return { section: s.section, revision: s.revision, verdict: verdict!, ...(said ? { note: said } : {}) };
    });
    const isSent = report(await sendReview({ project: ctx.project, itemUid: ctx.itemUid, verdicts }));
    setBusy(false);
    if (!isSent) return;
    const judgedKeys = new Set(marked.map(draftKey));
    setDrafts(Object.fromEntries(Object.entries(drafts).filter(([key]) => !judgedKeys.has(key))));
    setSent({ judged: verdicts, waiting: toJudge.filter((s) => !marked.includes(s)).map((s) => s.section) });
  };

  if (sent) return <div id="review" className="review"><Sent {...sent} onBack={() => setSent(null)} /></div>;
  return (
    <div id="review" className="review">
      {!canJudge && <p className="review-who">{review.reviewers.length ? `Only ${review.reviewers.join(", ")} can judge these sections.` : "No reviewer is set for this project, so nobody can judge these sections yet."}</p>}
      {[...review.sections.filter(needsVerdict), ...review.sections.filter((s) => !needsVerdict(s))].map((s) => (
        <SectionCard key={draftKey(s)} s={s} me={ctx.me} draft={canJudge ? draftOf(s) : {}} onChange={canJudge ? (next) => change(s, next) : null} />
      ))}
      {canJudge && toJudge.length > 0 && (
        <div className="review-bar">
          <span role="status">{missingNote ? `Add a note to: ${missingNote.section}` : `${marked.length} of ${toJudge.length} marked. Nothing is sent yet.`}</span>
          <button type="button" className="review-submit" disabled={busy || !marked.length || !!missingNote} onClick={() => void submit()}>Submit review</button>
        </div>
      )}
    </div>
  );
}

export function SectionCard({ s, me, draft, onChange }: { s: SectionView; me: string; draft: Draft; onChange: ((next: Draft) => void) | null }) {
  const id = `review-note-${draftKey(s).replace(/\W+/g, "-")}`;
  const isSettled = !needsVerdict(s) && !draft.open;
  const hasQuestion = s.openQuestions.length > 0;
  const pick = (verdict: Verdict) => {
    const next = draft.verdict === verdict ? null : verdict;
    onChange?.({ verdict: next });
    if (showsAnswerBox(next, hasQuestion)) setTimeout(() => document.getElementById(id)?.focus({ preventScroll: true }), 0);
  };
  const title = (
    <div className="review-top">
      <h2>{s.section}</h2>
      {tagsOf(s).map((t) => <span key={t} className={`review-tag ${TONES[t]}`}>{t}</span>)}
    </div>
  );
  if (isSettled) {
    return (
      <section className="review-card settled">
        {title}
        {s.status !== "approved" && <Said s={s} me={me} />}
        <details>
          <summary>Show the {s.status === "approved" ? "approved" : "proposed"} text</summary>
          {s.status === "approved" && <Said s={s} me={me} />}
          <Replaces s={s} />
          <SectionText s={s} />
          {onChange && <button type="button" onClick={() => onChange({ open: true })}>Change my verdict</button>}
        </details>
      </section>
    );
  }
  return (
    <section className={`review-card ${needsVerdict(s) ? "attn" : ""}`}>
      <div className="review-row">
        <div>
          {title}
          <Said s={s} me={me} />
          <Replaces s={s} />
          <SectionText s={s} />
        </div>
        {onChange && (
          <div className="review-acts">
            {CHOICES.map((c) => (
              <button key={c.verdict} type="button" className={c.tone} aria-pressed={draft.verdict === c.verdict}
                      aria-label={`${c.label}: ${s.section}`} title={c.label} onClick={() => pick(c.verdict)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d={c.icon} /></svg>
              </button>
            ))}
          </div>
        )}
      </div>
      {onChange && showsAnswerBox(draft.verdict, hasQuestion) && (
        <div className="review-note">
          <label htmlFor={id}>{noteLabel(draft.verdict!, hasQuestion)}</label>
          <textarea id={id} value={draft.note ?? ""} onChange={(e) => onChange({ note: e.target.value })} />
        </div>
      )}
    </section>
  );
}

function noteLabel(verdict: Verdict, hasQuestion: boolean): string {
  if (verdict === "changes requested") return "What should change?";
  if (hasQuestion) return "Your answer (optional)";
  return "Why (optional)";
}

function Said({ s, me }: { s: SectionView; me: string }) {
  const latest = s.notes.at(-1);
  const isOnLastVerdict = latest && latest.revision === s.lastJudged?.revision;
  return (
    <>
      {isOnLastVerdict && <p className="review-said"><b>{latest.by.user === me ? "Your note" : `${latest.by.user}'s note`}:</b> {visible(latest.text)}</p>}
      {s.openQuestions.map((q) => <p key={`${q.at} ${q.question}`} className="review-said"><b>The planner asks:</b> {visible(q.question)}</p>)}
    </>
  );
}

const Replaces = ({ s }: { s: SectionView }) => (s.replaces ? <p className="review-replaces">Replaces <b>{s.replaces}</b></p> : null);

const SIGN = { same: "", add: "+", del: "−" };

function SectionText({ s }: { s: SectionView }) {
  const before = textBefore(s);
  const lines: DiffLine[] = before === null ? diffLines(s.text, s.text) : diffLines(before, s.text);
  const isSteps = s.scope === "scenario";
  return (
    <div className={`review-text ${isSteps ? "steps" : "prose"}`}>
      {lines.map((line, i) => (
        <div key={i} className={`line-${line.kind}`}>
          {line.kind !== "same" && <i aria-label={line.kind === "add" ? "added" : "removed"}>{SIGN[line.kind]}</i>}
          {isSteps ? <Step text={visible(line.text)} /> : visible(line.text)}
        </div>
      ))}
    </div>
  );
}

function Step({ text }: { text: string }) {
  const [, indent, keyword, rest] = /^(\s*)((?:Given|When|Then|And|But)\b)?(.*)$/s.exec(text)!;
  return (
    <>
      {indent}{keyword && <b>{keyword}</b>}
      {rest.split(/([a-z]+:[a-z][a-z-]*)/g).map((part, i) => (i % 2 ? <em key={i}>{part}</em> : part))}
    </>
  );
}

const visible = (text: string): string =>
  text.replace(/[^\S \t\n]|(?![\t\n])[\p{Cc}\p{Cf}]/gu, (c) => `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);

function Sent({ judged, waiting, onBack }: { judged: { section: string; verdict: Verdict }[]; waiting: string[]; onBack: () => void }) {
  const groups = [
    ...OUTCOMES.map((o) => ({ heading: o.heading, sections: judged.filter((j) => j.verdict === o.verdict).map((j) => j.section) })),
    { heading: "Still waiting for you", sections: waiting },
  ].filter((g) => g.sections.length);
  return (
    <section className="review-card" role="status">
      {groups.map((g) => (
        <div key={g.heading} className="review-outcome">
          <h2>{g.heading}</h2>
          <ul>{g.sections.map((s) => <li key={s}>{s}</li>)}</ul>
        </div>
      ))}
      <button type="button" onClick={onBack}>Back to the sections</button>
    </section>
  );
}

function useDrafts(storageKey: string): [Drafts, (next: Drafts) => void] {
  const [drafts, setDrafts] = useState<Drafts>({});
  useEffect(() => {
    try {
      setDrafts(JSON.parse(window.localStorage.getItem(storageKey) ?? "{}"));
    } catch {
      setDrafts({});
    }
  }, [storageKey]);
  const save = (next: Drafts) => {
    setDrafts(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      return;
    }
  };
  return [drafts, save];
}
