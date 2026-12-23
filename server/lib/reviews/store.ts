import type { Db, Row } from "../db";
import { nowIso } from "../model";
import {
  currentRevision, judgeProposal, statusOf, textInForce, VERDICTS, viewSections,
  type Actor, type Judgement, type Note, type ProposalResult, type ProposedSection, type SectionRecord, type SectionVerdict, type SectionView, type Verdict,
} from "./sections";

const MAX_SECTIONS = 1000;
const MAX_TEXT = 256 * 1024;

export class ReviewError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export interface ItemReview {
  sections: SectionView[];
  everProposed: boolean;
  reviewers: string[];
}

export async function readRecords(d: Pick<Db, "query">, project: string): Promise<SectionRecord[]> {
  const [sections, revisions, verdicts, questions] = [
    await d.query("select section, scope, file from review_sections where project = $1 order by position", [project]),
    await d.query(
      `select r.*, i.id as proposal from review_revisions r join items i on i.project = r.project and i.uid = r.item_uid
        where r.project = $1 and r.withdrawn_at is null order by r.section, r.revision`, [project]),
    await d.query(
      `select v.section, v.revision, v.verdict, v.note, s.at, s.by from review_verdicts v join review_submissions s on s.id = v.submission_id
        where s.project = $1 order by s.id`, [project]),
    await d.query("select section, note, question, at, by from review_questions where project = $1 order by id", [project]),
  ];
  const bySection = <T extends Row>(rows: T[]) => Map.groupBy(rows, (r) => r.section as string);
  const revisionsOf = bySection(revisions);
  const verdictsOf = bySection(verdicts);
  const questionsOf = bySection(questions);
  return sections.flatMap(({ section, scope, file }) => {
    const kept = revisionsOf.get(section);
    if (!kept) return [];
    const judged = verdictsOf.get(section) ?? [];
    return [{
      section, scope, file,
      revisions: kept.map((r) => ({
        revision: r.revision,
        proposal: r.proposal,
        text: r.text,
        inSpecs: r.in_specs,
        ...(r.replaces ? { replaces: r.replaces } : {}),
        ...(r.replaced_text !== null ? { replacedText: r.replaced_text } : {}),
        at: r.at,
        by: r.by,
        judgement: judgementOf(r, judged),
      })),
      notes: notesOf(judged, questionsOf.get(section) ?? []),
    }];
  });
}

function judgementOf(revision: Row, verdicts: Row[]): Judgement | null {
  const latest = verdicts.findLast((v) => v.revision === revision.revision);
  if (latest) return { verdict: latest.verdict, at: latest.at, by: latest.by };
  return revision.repeats_denied ? { verdict: "denied", at: revision.at, by: revision.by, repeatsDenied: true } : null;
}

function notesOf(verdicts: Row[], questions: Row[]): Note[] {
  return verdicts
    .filter((v) => v.note)
    .map((v, i) => ({
      note: i + 1,
      revision: v.revision,
      text: v.note,
      at: v.at,
      by: v.by,
      questions: questions.filter((q) => q.note === i + 1).map(({ question, at, by }) => ({ question, at, by })),
    }));
}

export async function reviewersOf(d: Pick<Db, "query">, project: string): Promise<string[]> {
  const [p] = await d.query("select reviewers from projects where key = $1", [project]);
  return p?.reviewers ?? [];
}

export async function itemReview(d: Pick<Db, "query">, project: string, itemUid: string): Promise<ItemReview> {
  const [item] = await d.query(
    `select id, exists (select 1 from review_revisions r where r.project = i.project and r.item_uid = i.uid) as ever_proposed
       from items i where project = $1 and uid = $2`, [project, itemUid]);
  if (!item) throw new ReviewError("no such item", 404);
  return {
    sections: item.ever_proposed ? viewSections(await readRecords(d, project), item.id) : [],
    everProposed: item.ever_proposed,
    reviewers: await reviewersOf(d, project),
  };
}

export async function propose(d: Db, project: string, itemUid: string, by: Actor, input: unknown): Promise<ProposalResult[]> {
  const proposed = checkedSections(input);
  return d.tx(async (t) => {
    const item = await lockForReview(t, project, itemUid);
    const records = await readRecords(t, project);
    const judged = proposed.map((p) => ({ proposed: p, ...judgeProposal(records, item.id, p, textInForce(records, p, proposed)) }));
    const results = judged.map(({ proposed: p, outcome, why }) => ({ section: p.section, outcome, ...(why ? { why } : {}) }));
    if (results.some((r) => r.outcome === "refused")) return results;

    const isMarkedDenied = (section: string) => {
      const record = records.find((r) => r.section === section);
      return !!record && statusOf(currentRevision(record)) === "denied";
    };
    const waiting = judged.filter((j) => j.outcome === "waiting");
    const deniedAgain = judged.filter((j) => j.outcome === "denied" && !isMarkedDenied(j.proposed.section));
    const at = nowIso();
    for (const { proposed: p } of waiting) await addRevision(t, project, itemUid, p, at, by, false);
    for (const { proposed: p } of deniedAgain) await addRevision(t, project, itemUid, p, at, by, true);
    if (waiting.length || deniedAgain.length) await signalReviewChanged(t, project);
    if (waiting.length) await notifyReviewers(t, project, itemUid, "review", by.user);
    return results;
  });
}

function checkedSections(input: unknown): ProposedSection[] {
  if (!Array.isArray(input) || !input.length) throw new ReviewError("a proposal needs a list of sections, with at least one");
  if (input.length > MAX_SECTIONS) throw new ReviewError(`a proposal holds at most ${MAX_SECTIONS} sections`);
  const sections = input.map(checkedSection);
  const repeated = sections.find((s, i) => sections.findIndex((other) => other.section === s.section) !== i);
  if (repeated) throw new ReviewError(`the proposal holds "${repeated.section}" twice`);
  return sections;
}

function checkedSection(raw: Record<string, unknown> | null, i: number): ProposedSection {
  const at = `section ${i + 1}${typeof raw?.section === "string" ? ` (${raw.section})` : ""}`;
  const isText = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_TEXT && !v.includes("\u0000");
  const isName = (v: unknown): v is string => isText(v) && !!v.trim();
  if (!raw || !isName(raw.section) || !isName(raw.scope) || !isName(raw.file)) throw new ReviewError(`${at}: section, scope and file must be text`);
  const { section, scope, file, text, inSpecs, replaces, replacedText } = raw;
  if (text !== null && !isName(text)) throw new ReviewError(`${at}: text must be text of at most ${MAX_TEXT / 1024} KB, or null for a removal`);
  if (inSpecs !== null && !isText(inSpecs)) throw new ReviewError(`${at}: inSpecs must be the text in the specs, or null`);
  if (text === null && inSpecs === null) throw new ReviewError(`${at}: it is not in the specs, so there is nothing to remove`);
  if (replaces !== undefined && (!isName(replaces) || replaces === section || text === null)) throw new ReviewError(`${at}: replaces must name another section, on a section with text`);
  if (replacedText !== undefined && (!isText(replacedText) || replaces === undefined)) throw new ReviewError(`${at}: replacedText is the text of the section named in replaces`);
  return { section, scope, file, text, inSpecs, ...(replaces !== undefined ? { replaces } : {}), ...(replacedText !== undefined ? { replacedText } : {}) };
}

async function lockForReview(t: Db, project: string, itemUid: string): Promise<{ id: string }> {
  const [p] = await t.query("select key from projects where key = $1 for update", [project]);
  if (!p) throw new ReviewError("no such project", 404);
  const [item] = await t.query("select id from items where project = $1 and uid = $2", [project, itemUid]);
  if (!item) throw new ReviewError("no such item", 404);
  return item as { id: string };
}

async function addRevision(t: Db, project: string, itemUid: string, p: ProposedSection, at: string, by: Actor, repeatsDenied: boolean): Promise<void> {
  await t.query(
    `insert into review_sections (project, section, scope, file) values ($1, $2, $3, $4)
     on conflict (project, section) do update set file = excluded.file`, [project, p.section, p.scope, p.file]);
  await t.query(
    `insert into review_revisions (project, section, revision, item_uid, text, in_specs, replaces, replaced_text, repeats_denied, at, by)
     select $1, $2, coalesce(max(revision), 0) + 1, $3, $4, $5, $6, $7, $8, $9, $10::jsonb from review_revisions where project = $1 and section = $2`,
    [project, p.section, itemUid, p.text, p.inSpecs, p.replaces ?? null, p.replacedText ?? null, repeatsDenied, at, JSON.stringify(by)]);
}

const signalReviewChanged = (t: Db, project: string) => t.query("update projects set review_seq = review_seq + 1 where key = $1", [project]);

async function notifyReviewers(t: Db, project: string, itemUid: string, kind: "review" | "review-question", actor: string): Promise<void> {
  await t.query(
    `insert into notifications (handle, kind, project, item_uid, actor)
     select h, $3, $1, $2, $4 from projects p, unnest(p.reviewers) h
      where p.key = $1 and not exists (select 1 from notifications n
             where n.handle = h and n.kind = $3 and n.project = $1 and n.item_uid = $2 and n.read_at is null)`,
    [project, itemUid, kind, actor]);
}

async function currentInItem(t: Db, project: string, proposal: string, section: unknown): Promise<SectionRecord> {
  const record = (await readRecords(t, project)).find((r) => r.section === section);
  if (!record || currentRevision(record).proposal !== proposal) throw new ReviewError(`${proposal} has no proposed section "${section}"`, 404);
  return record;
}

export async function ask(d: Db, project: string, itemUid: string, by: Actor, input: { section?: unknown; note?: unknown; question?: unknown }): Promise<{ note: number }> {
  const question = typeof input.question === "string" ? input.question.replaceAll("\u0000", "").trim() : "";
  if (!question) throw new ReviewError("ask a question");
  return d.tx(async (t) => {
    const item = await lockForReview(t, project, itemUid);
    const { section, notes } = await currentInItem(t, project, item.id, input.section);
    const note = input.note ?? notes.length;
    if (!notes.some((n) => n.note === note)) throw new ReviewError(`"${section}" has ${notes.length} note(s)${input.note ? `, and no note ${input.note}` : "; a question goes on a note"}`);
    await t.query("insert into review_questions (project, section, note, question, at, by) values ($1, $2, $3, $4, $5, $6::jsonb)",
      [project, section, note, question, nowIso(), JSON.stringify(by)]);
    await signalReviewChanged(t, project);
    await notifyReviewers(t, project, itemUid, "review-question", by.user);
    return { note: note as number };
  });
}

export async function withdraw(d: Db, project: string, itemUid: string, by: Actor, section: unknown): Promise<{ withdrew: number; status: string | null }> {
  return d.tx(async (t) => {
    const item = await lockForReview(t, project, itemUid);
    const record = await currentInItem(t, project, item.id, section);
    const current = currentRevision(record);
    const status = statusOf(current);
    if (status !== "waiting") throw new ReviewError(`"${record.section}" is ${status}; only a section that is waiting can be withdrawn`, 409);
    await t.query("update review_revisions set withdrawn_at = $4, withdrawn_by = $5::jsonb where project = $1 and section = $2 and revision = $3",
      [project, record.section, current.revision, nowIso(), JSON.stringify(by)]);
    await signalReviewChanged(t, project);
    const previous = record.revisions.at(-2);
    return { withdrew: current.revision, status: previous ? statusOf(previous) : null };
  });
}

export async function submitReview(d: Db, project: string, itemUid: string, by: Actor, input: unknown): Promise<SectionVerdict[]> {
  if (!Array.isArray(input) || !input.length) throw new ReviewError("a review needs at least one verdict");
  return d.tx(async (t) => {
    const item = await lockForReview(t, project, itemUid);
    if (!(await reviewersOf(t, project)).includes(by.user)) throw new ReviewError(`${by.user} is not a reviewer of ${project}`, 403);
    const records = await readRecords(t, project);
    const problems = input.flatMap((v: Partial<SectionVerdict> | null, i) => {
      const at = `verdict ${i + 1}${v?.section ? ` (${v.section})` : ""}`;
      const record = records.find((r) => r.section === v?.section);
      const current = record && currentRevision(record);
      if (!v || current?.proposal !== item.id) return [{ status: 409, problem: `${at}: ${item.id} no longer proposes it` }];
      if (input.findIndex((other) => other?.section === v.section) !== i) return [{ status: 400, problem: `${at}: the section is judged twice` }];
      if (!VERDICTS.includes(v.verdict as Verdict)) return [{ status: 400, problem: `${at}: verdict must be ${VERDICTS.join(", ")}` }];
      if (v.revision !== current.revision) return [{ status: 409, problem: `${at}: its text changed since you read it` }];
      if (v.note !== undefined && typeof v.note !== "string") return [{ status: 400, problem: `${at}: note must be text` }];
      if (v.verdict === "changes requested" && !v.note?.trim()) return [{ status: 400, problem: `${at}: requesting changes needs a note saying what to change` }];
      return [];
    });
    if (problems.length) throw new ReviewError(problems.map((p) => p.problem).join("\n"), problems.some((p) => p.status === 409) ? 409 : 400);

    const verdicts = (input as SectionVerdict[]).map(({ section, revision, verdict, note }) => {
      const said = note?.replaceAll("\u0000", "").trim();
      return { section, revision, verdict, ...(said ? { note: said } : {}) };
    });
    const [{ id }] = await t.query("insert into review_submissions (project, item_uid, at, by) values ($1, $2, $3, $4::jsonb) returning id",
      [project, itemUid, nowIso(), JSON.stringify(by)]);
    for (const v of verdicts) {
      await t.query("insert into review_verdicts (submission_id, section, revision, verdict, note) values ($1, $2, $3, $4, $5)",
        [id, v.section, v.revision, v.verdict, v.note ?? null]);
    }
    await signalReviewChanged(t, project);
    return verdicts;
  });
}
