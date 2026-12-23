export const VERDICTS = ["approved", "denied", "changes requested"] as const;
export type Verdict = (typeof VERDICTS)[number];
export type Status = Verdict | "waiting";

export interface Actor {
  user: string;
  role?: string;
  session?: string;
}

export interface ProposedSection {
  section: string;
  scope: string;
  file: string;
  text: string | null;
  inSpecs: string | null;
  replaces?: string;
  replacedText?: string;
}

export interface SectionVerdict {
  section: string;
  revision: number;
  verdict: Verdict;
  note?: string;
}

export interface Judgement {
  verdict: Verdict;
  at: string;
  by: Actor;
  repeatsDenied?: true;
}

export interface Revision {
  revision: number;
  proposal: string;
  text: string | null;
  inSpecs: string | null;
  replaces?: string;
  replacedText?: string;
  at: string;
  by: Actor;
  judgement: Judgement | null;
}

export interface Question {
  question: string;
  at: string;
  by: Actor;
}

export interface Note {
  note: number;
  revision: number;
  text: string;
  at: string;
  by: Actor;
  questions: Question[];
}

export interface SectionRecord {
  section: string;
  scope: string;
  file: string;
  revisions: Revision[];
  notes: Note[];
}

export type Outcome = "waiting" | "unchanged" | "already waiting" | "denied" | "refused";

export interface ProposalResult {
  section: string;
  outcome: Outcome;
  why?: string;
}

export interface SectionView {
  section: string;
  scope: string;
  file: string;
  proposal: string;
  status: Status;
  revision: number;
  text: string | null;
  inSpecs: string | null;
  approved: string | null;
  lastJudged: { revision: number; verdict: Verdict; text: string | null } | null;
  changedSinceReview: boolean;
  notes: Note[];
  replaces?: string;
  replacedText?: string;
  openQuestions: Question[];
}

export function canonical(text: string): string {
  const endOfHashLine = "\u0000";
  return text
    .replace(/^[ \t]*#[^\n]*/gm, (line) => `${line} ${endOfHashLine} `)
    .replace(/\s+/g, " ")
    .trim();
}

export const sameProposedText = (a: string | null, b: string | null): boolean =>
  a === null || b === null ? a === b : canonical(a) === canonical(b);

export const currentRevision = (record: SectionRecord): Revision => record.revisions.at(-1)!;

export const statusOf = (revision: Revision): Status => revision.judgement?.verdict ?? "waiting";

const lastJudged = (record: SectionRecord): Revision | null =>
  record.revisions.findLast((r) => r.judgement && !r.judgement.repeatsDenied) ?? null;

const DESCRIPTION = " (description)";
const isDescription = (id: string): boolean => id.endsWith(DESCRIPTION) && !id.includes(">");

const NESTED = "\u0000";
const nameKey = (id: string): string => (id.includes(">") ? id.replaceAll(">", "›") + NESTED : id);

function keyUnderTitle(id: string, from: string, to: string): string | undefined {
  const prefix = (description: string) => `${description.slice(0, -DESCRIPTION.length)} › `;
  const key = nameKey(id);
  return key.endsWith(NESTED) && key.startsWith(prefix(from)) ? prefix(to) + key.slice(prefix(from).length) : undefined;
}

interface Standing {
  text: string | null;
  replacedBy?: string;
}

interface Standings {
  of(section: string): Standing | undefined;
  replacing(section: string): string | undefined;
}

export function approvedStandings(records: SectionRecord[]): Standings {
  const approvals = records
    .flatMap(({ section, revisions }) => {
      const approved = revisions.findLast((r) => r.judgement?.verdict === "approved");
      return approved ? [{ section, text: approved.text, replaces: approved.replaces, at: approved.judgement!.at }] : [];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
  const standings = new Map<string, Standing>();
  for (const { section, text, replaces } of approvals) {
    standings.set(nameKey(section), { text });
    if (replaces) standings.set(nameKey(replaces), { text: null, replacedBy: section });
  }
  const renames = approvals.flatMap(({ section, replaces }) => (replaces ? [{ from: replaces, to: section }] : []));
  for (const { from, to } of renames.filter((r) => isDescription(r.from))) approveUnderNewTitle(standings, from, to);
  return {
    of: (section) => standings.get(nameKey(section)),
    replacing: (section) => renames.find((r) => r.to === section && standings.get(nameKey(r.from))?.replacedBy === section)?.from,
  };
}

function approveUnderNewTitle(standings: Map<string, Standing>, from: string, to: string): void {
  for (const [key, { text }] of [...standings]) {
    const renamed = keyUnderTitle(key, from, to);
    if (renamed && text !== null && !standings.has(renamed)) standings.set(renamed, { text });
  }
}

export function textInForce(records: SectionRecord[], proposed: ProposedSection, together: ProposedSection[]): string | null {
  const standings = approvedStandings(records);
  const standing = standings.of(proposed.section);
  if (standing) return standing.text;
  return proposed.inSpecs ?? textUnderOldTitle(standings, proposed, together);
}

function textUnderOldTitle(standings: Standings, { section, replaces, replacedText }: ProposedSection, together: ProposedSection[]): string | null {
  const isCarriedOver = !!replaces && together.some((title) => {
    const oldTitle = isDescription(title.section) ? title.replaces ?? standings.replacing(title.section) : undefined;
    return !!oldTitle && keyUnderTitle(section, title.section, oldTitle) === nameKey(replaces);
  });
  return isCarriedOver ? replacedText ?? null : null;
}

function isDeniedText(records: SectionRecord[], { section, scope, text }: ProposedSection): boolean {
  const judgedAlike = records
    .filter((record) => (text === null ? record.section === section : record.scope === scope))
    .flatMap((record) => record.revisions)
    .filter((r) => r.judgement && sameProposedText(r.text, text))
    .sort((a, b) => a.judgement!.at.localeCompare(b.judgement!.at));
  return judgedAlike.at(-1)?.judgement!.verdict === "denied";
}

export function judgeProposal(records: SectionRecord[], proposal: string, proposed: ProposedSection, inForce: string | null): { outcome: Outcome; why?: string } {
  const record = records.find((r) => r.section === proposed.section);
  const current = record && currentRevision(record);
  const status = current && statusOf(current);
  const isOpen = status === "waiting" || status === "changes requested";
  const isOpenHere = isOpen && current!.proposal === proposal;
  const repeatsOpenText = isOpenHere && sameProposedText(current!.text, proposed.text);

  if (repeatsOpenText && status === "changes requested") return { outcome: "refused", why: "changes were requested and the text is the same; revise it, or ask about the note" };
  if (repeatsOpenText) return { outcome: "already waiting" };
  if (sameProposedText(inForce, proposed.text)) return { outcome: "unchanged" };
  if (isOpen && !isOpenHere) return { outcome: "refused", why: `it is ${status} in proposal ${current!.proposal}; revise it there` };
  if (isDeniedText(records, proposed)) return { outcome: "denied", why: "this exact text was denied; propose different text" };
  return { outcome: "waiting" };
}

export function viewSections(records: SectionRecord[], proposal: string): SectionView[] {
  const standings = approvedStandings(records);
  return records
    .filter((record) => currentRevision(record).proposal === proposal)
    .map((record): SectionView => {
      const { section, scope, file, notes } = record;
      const current = currentRevision(record);
      const judged = lastJudged(record);
      const standing = standings.of(section);
      const isApprovedUnderOldTitle = statusOf(current) === "waiting" && !!standing && sameProposedText(standing.text, current.text);
      const status = isApprovedUnderOldTitle ? "approved" : statusOf(current);
      return {
        section,
        scope,
        file,
        proposal,
        status,
        revision: current.revision,
        text: current.text,
        inSpecs: current.inSpecs,
        approved: standing?.text ?? null,
        lastJudged: judged && { revision: judged.revision, verdict: judged.judgement!.verdict, text: judged.text },
        changedSinceReview: status === "waiting" && judged !== null,
        notes,
        ...(current.replaces ? { replaces: current.replaces } : {}),
        ...(current.replacedText !== undefined ? { replacedText: current.replacedText } : {}),
        openQuestions: notes.flatMap((n) => n.questions).filter((q) => !judged || q.at > judged.judgement!.at),
      };
    });
}

export const needsVerdict = (s: SectionView): boolean => s.status === "waiting" || s.openQuestions.length > 0;

export function textBefore(s: SectionView): string | null {
  if (s.replaces) return s.replacedText ?? null;
  if (s.text === null) return s.approved ?? s.inSpecs;
  if (s.status !== "waiting") return null;
  return s.lastJudged?.text ?? s.approved ?? s.inSpecs;
}

export type Tag = "New" | "Changed" | "Question for you" | "Denied before, new text" | "Removal" | "Renamed" | "Approved" | "Denied" | "Changes requested";

export function tagsOf(s: SectionView): Tag[] {
  const operation: Tag[] = s.text === null ? ["Removal"] : s.replaces ? ["Renamed"] : [];
  if (s.openQuestions.length) return ["Question for you", ...operation];
  if (s.status === "approved") return ["Approved", ...operation];
  if (s.status === "denied") return ["Denied", ...operation];
  if (s.status === "changes requested") return ["Changes requested", ...operation];
  if (s.lastJudged?.verdict === "denied" && s.text !== null) return ["Denied before, new text", ...operation];
  if (operation.length) return operation;
  return textBefore(s) === null ? ["New"] : ["Changed"];
}

export const showsAnswerBox = (verdict: Verdict | null | undefined, hasQuestion: boolean): boolean =>
  !!verdict && (verdict !== "approved" || hasQuestion);
