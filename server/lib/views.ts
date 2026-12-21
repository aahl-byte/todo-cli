// Read models for the dashboard pages. Every entity carries its `versions`
// so actions can send the base they were rendered with.
import type { Db, Row } from "./db";
import { CHECK_KINDS, COMPLETE, PARKED, PAST_TRIAGE, aiTriageSql, deriveCalcStatus, itemBranches, tagList } from "./model";
import { listDocs } from "./docs";
import { itemReview } from "./reviews/store";
import { matchEntries, matches, type Entry } from "./filters";
import { unresolvedEdges, type GitFacts } from "./gitfacts";
import { waitLines, type WaitLine } from "./waits";
import type { PrStatus } from "./github";
import { repoKey } from "./checkouts";
import type { RepoChoices } from "./repo-choices";

export interface Project {
  key: string;
  name: string;
  deploy_step: boolean;
  seq: number;
  review_seq: number;
}

export async function projects(d: Db): Promise<Project[]> {
  const rows = await d.query("select key, name, deploy_step, seq, review_seq from projects order by key");
  return rows.map((r) => ({ ...r, seq: Number(r.seq), review_seq: Number(r.review_seq) }) as Project);
}

export async function project(d: Db, key: string): Promise<Project | null> {
  const [r] = await d.query("select key, name, deploy_step, seq, review_seq from projects where key = $1", [key]);
  return r ? ({ ...r, seq: Number(r.seq), review_seq: Number(r.review_seq) } as Project) : null;
}

export async function users(d: Db): Promise<{ handle: string; name: string | null }[]> {
  return d.query("select handle, name from users order by handle") as any;
}

export interface Card extends Row {
  uid: string;
  id: string;
  title: string;
  type: string;
  status: string;
  priority: string | null;
  creator: string | null;
  developer: string | null;
  qa_assignee: string | null;
  created: string;
  completed: string | null;
  super_phase: number | null;
  versions: Record<string, number>;
  task_statuses: string[];
  task_phases: number[];
  open_questions: number;
  pending_pre: number;
  pending_post: number;
  /** Linked Jira issues, with the status the bridge last saw. */
  jira: { key: string; status: string | null }[];
  last_via: string | null;
  last_to: string | null;
  request_meta: { version: number; triaged: boolean } | null;
  extra: Record<string, any> | null;
  /** Ids of the items whose unlanded work this one waits on, from its git facts (a stored value, so checked before use). */
  waits_on: unknown;
  /** For the viewer passed to cards(): open questions they asked themself, which wait on someone else. */
  my_open_questions?: number;
  /** For the viewer: answers to their questions that arrived since they last opened the item, and comments they
   * haven't marked seen. */
  unseen_answers?: number;
  unseen_comments?: number;
}

/** Per-viewer counts. An entry is the viewer's own only when they wrote it themself, not through their agent.
 * Unseen means newer than their last visit; an item never visited counts from when they joined, if it's theirs.
 * A comment stays unseen until marked seen, on items they've visited or are on. */
function viewerColumns(me: string) {
  const mine = (n: string) => `(${n}.author = ${me} and coalesce(${n}.via, 'human') <> 'agent')`;
  const since = `coalesce((select s.seen_at from item_seen s where s.handle = ${me} and s.project = i.project and s.item_uid = i.uid),
                          case when ${me} in (i.developer, i.qa_assignee, i.creator) then (select u.created from users u where u.handle = ${me}) end)`;
  const open = "n.kind = 'clarification' and coalesce(n.meta->>'state', 'open') <> 'answered'";
  return `,
       (select count(*)::int from notes n where n.item_uid = i.uid and n.project = i.project and ${open} and not ${mine("n")}) as open_questions,
       (select count(*)::int from notes n where n.item_uid = i.uid and n.project = i.project and ${open} and ${mine("n")}) as my_open_questions,
       (select count(*)::int from notes n where n.item_uid = i.uid and n.project = i.project and n.kind = 'clarification'
           and n.meta->>'state' = 'answered' and n.author = ${me} and not ${aiTriageSql("n")}
           and not (n.meta->>'answered_by' = ${me} and coalesce(n.meta->>'answered_via', 'human') <> 'agent')
           and (n.meta->>'answered_at')::timestamptz > ${since}) as unseen_answers,
       (select count(*)::int from notes n where n.item_uid = i.uid and n.project = i.project and n.kind in ('comment', 'qa-rejection')
           and not ${mine("n")} and ${since} is not null
           and not (n.via = 'agent' and exists (select 1 from notes q where q.project = n.project and q.uid = n.meta->>'thread' and ${aiTriageSql("q")}))
           and case when jsonb_typeof(n.meta->'seen_by') = 'array' then not n.meta->'seen_by' @> to_jsonb(${me}::text)
                    else n.ts::timestamptz > ${since} end) as unseen_comments`;
}

/** Board cards. Pass `me` for the viewer's counts: open_questions then leaves out the viewer's own. */
export async function cards(d: Db, key: string, where = "", params: unknown[] = [], me?: string): Promise<Card[]> {
  const viewer = me ? viewerColumns(`$${params.length + 2}`) : "";
  const rows = await d.query(
    `select i.*,
       coalesce((select jsonb_agg(jsonb_build_object('key', l.jira_key, 'status', l.jira_status) order by l.linked_at, l.jira_key)
                   from jira_links l where l.item_uid = i.uid and l.project = i.project and l.source = 'field'), '[]'::jsonb) as jira,
       coalesce((select array_agg(t.status order by t.phase nulls last, t.position, t.n) from tasks t where t.item_uid = i.uid and t.project = i.project), '{}') as task_statuses,
       coalesce((select array_agg(coalesce(t.phase, -1) order by t.phase nulls last, t.position, t.n) from tasks t where t.item_uid = i.uid and t.project = i.project), '{}') as task_phases,
       ${viewer ? "" : "(select count(*)::int from notes n where n.item_uid = i.uid and n.project = i.project and n.kind = 'clarification' and coalesce(n.meta->>'state', 'open') <> 'answered') as open_questions,"}
       (select count(*)::int from checks c where c.item_uid = i.uid and c.project = i.project and c.timing = 'pre-deploy' and c.status <> 'done') as pending_pre,
       (select count(*)::int from checks c where c.item_uid = i.uid and c.project = i.project and c.timing = 'post-deploy' and c.status <> 'done') as pending_post,
       (select h.via from status_history h where h.item_uid = i.uid and h.project = i.project and h.field is null order by h.n desc limit 1) as last_via,
       (select jsonb_build_object('version', coalesce((n.meta->>'version')::int, 1), 'triaged', coalesce((n.meta->>'triaged')::boolean, false))
          from notes n where n.item_uid = i.uid and n.project = i.project and n.kind = 'ticket-request'
          order by coalesce((n.meta->>'version')::int, 1) desc, n.n desc limit 1) as request_meta,
       (select h.to_status from status_history h where h.item_uid = i.uid and h.project = i.project and h.field is null order by h.n desc limit 1) as last_to,
       (select g.data->'waits_on' from git_facts g where g.project = i.project and g.item_uid = i.uid) as waits_on${viewer}
     from items i
     where i.project = $1 ${where}
     order by i.created, i.id`, [key, ...params, ...(me ? [me] : [])]);
  return rows as Card[];
}

export interface BoardFilters {
  review?: boolean;
  entries?: Entry[];
  view?: "merged" | "tabs";
  tab?: number;
  type?: string;
  app?: string;
  /** A tag the card carries, in any case. */
  tag?: string;
  parked?: boolean;
  /** Text in the title, id, any branch or a linked Jira key. */
  search?: string;
}

export function searchMatches(c: Card, search: string): boolean {
  const s = search.trim().toLowerCase();
  if (!s) return true;
  return [c.title, c.id, ...itemBranches(c.extra), ...c.jira.map((j) => j.key)]
    .some((v) => typeof v === "string" && v.toLowerCase().includes(s));
}

export const COLUMNS = [
  { key: "open", label: "Open", statuses: ["qa-rejected", "in-triage", "blocked", "requested"] },
  { key: "ready", label: "Ready", statuses: ["review", "todo"] },
  { key: "progress", label: "In progress", statuses: ["in-progress"] },
  { key: "qa", label: "QA", statuses: ["ready-for-qa", "in-qa"] },
  { key: "deploy", label: "Deploy", statuses: ["qa-approved", "ready-to-deploy"] },
  { key: "shipped", label: "Shipped", statuses: ["deployed", "done"] },
  { key: "parked", label: "Parked", statuses: PARKED },
];

const SHIPPED_DAYS = 14;

/** Cards past the type, app and review filters, before the role entries. */
function baseFilter<T extends Card>(all: T[], f: BoardFilters, me: string): T[] {
  return all.filter((c) =>
    (!f.review || (c.status === "review" && c.last_to === "review" && c.last_via === "agent" && c.developer === me))
    && (!f.type || c.type === f.type)
    && (!f.app || c.extra?.app === f.app)
    && (!f.tag || tagList(c.extra?.tags).some((t) => t.toLowerCase() === f.tag!.toLowerCase()))
    && (!f.search || searchMatches(c, f.search)));
}

export function filterCards<T extends Card>(all: T[], f: BoardFilters, me: string): T[] {
  return matchEntries(baseFilter(all, f, me), f.entries ?? [], f.view ?? "tabs", f.tab ?? 0);
}

/** How many cards each entry's tab would show. */
export function tabCounts(all: Card[], f: BoardFilters, me: string): number[] {
  const base = baseFilter(all, f, me);
  return (f.entries ?? []).map((e) => base.filter((c) => matches(c, e)).length);
}

/** Still on the Shipped column: completed within the window. */
function shipped(c: Card, cutoff: number): boolean {
  return (!c.completed || Date.parse(c.completed) >= cutoff);
}

export async function board(d: Db, p: Project, f: BoardFilters, me: string, now = Date.now()) {
  const every = (await cards(d, p.key, "", [], me)).filter((c) => !c.extra?.archived);
  const cutoff = now - SHIPPED_DAYS * 864e5;
  const visible = every.filter((c) => (f.parked || !PARKED.includes(c.status))
    && (!["deployed", "done"].includes(c.status) || shipped(c, cutoff)));
  return { columns: columns(filterCards(every, f, me), p, f, cutoff), counts: tabCounts(visible, f, me) };
}

function columns(all: Card[], p: Project, f: BoardFilters, cutoff: number) {
  return COLUMNS
    .filter((col) => (col.key !== "parked" || f.parked) && (col.key !== "deploy" || p.deploy_step))
    .map((col) => ({
      ...col,
      // Grouped by status in the column's order, then bugs before features.
      items: all.filter((c) => col.statuses.includes(c.status)
        && (col.key !== "shipped" || shipped(c, cutoff)))
        .sort((a, b) => col.statuses.indexOf(a.status) - col.statuses.indexOf(b.status)
          || Number(b.type === "bug") - Number(a.type === "bug")),
    }));
}

/** Everything the item page shows, as plain rows with their versions. */
export async function item(d: Db, key: string, id: string) {
  const [it] = await cards(d, key, "and i.id = $2", [id]);
  if (!it) return null;
  const [tasks, notes, logs, checks, history, docs] = await Promise.all([
    d.query("select * from tasks where project = $2 and item_uid = $1 order by phase nulls last, position, n", [it.uid, key]),
    d.query("select * from notes where project = $2 and item_uid = $1 order by n", [it.uid, key]),
    d.query("select * from logs where project = $2 and item_uid = $1 order by n", [it.uid, key]),
    d.query("select * from checks where project = $2 and item_uid = $1 order by timing = 'post-deploy', n", [it.uid, key]),
    d.query("select * from status_history where project = $2 and item_uid = $1 order by n", [it.uid, key]),
    listDocs(d, key, it.uid),
  ]);
  const by = (k: string) => notes.filter((n) => n.kind === k);
  const moves = history.filter((h) => !h.field);
  const lastBlock = [...moves].reverse().find((h) => h.to_status === "blocked");
  return {
    item: {
      ...it,
      calc_status: deriveCalcStatus(tasks.map((t) => t.status)) ?? it.calc_status,
      blocked_from: it.status === "blocked" ? lastBlock?.from_status ?? null : null,
    },
    ...requestView(by("ticket-request"), it.status),
    // A reply in a question's thread shows there, not with the comments.
    questions: notes.filter((n) => n.kind === "clarification" || (n.kind === "comment" && n.meta?.thread)),
    comments: notes.filter((n) => (n.kind === "comment" && !n.meta?.thread) || n.kind === "qa-rejection"),
    notes: by("context"),
    links: by("link"),
    /** The plugin instance behind each dependency note a plugin wrote, for its edge in the git facts. */
    pluginEdges: Object.fromEntries(by("dependency").filter((n) => n.meta?.plugin).map((n) => [n.uid, String(n.meta.plugin)])) as Record<string, string>,
    logs,
    tasks,
    checks,
    history,
    docs,
    bounces: bounceCount(moves),
    related: await related(d, key, it.uid),
    files: it.jira.length ? await d.query(
      "select attachment_id, filename, mime, size, file_key from jira_files where project = $1 and issue_key = any($2::text[]) order by filename",
      [key, it.jira.map((j) => j.key)]) : [],
    phaseTitles: phaseTitles(it.extra),
    choices: await choices(d, key),
    classes: await classChoices(d, key),
    tags: await tagChoices(d, key),
    review: await itemReview(d, key, it.uid),
  };
}

/** Phase titles from `extra.phases`, keyed by phase number. */
export function phaseTitles(extra: Row | null | undefined): Record<string, string> {
  const raw = extra?.phases;
  if (!raw || typeof raw !== "object") return {};
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "string" && v.trim()) as [string, string][]);
}

/** Items related to this one, from either side, once each. Each row lists the
 * relation notes behind it, so removing it from either item removes them all. */
async function related(d: Db, key: string, uid: string) {
  const rows = await d.query(
    `select n.uid as note_uid, n.item_uid as note_item_uid, n.versions as note_versions,
            i.uid, i.id, i.title, i.status, i.developer
       from notes n join items i on i.project = n.project
        and i.uid = case when n.item_uid = $2 then n.meta->>'item' else n.item_uid end
      where n.project = $1 and n.kind = 'relation' and (n.item_uid = $2 or n.meta->>'item' = $2)
      order by n.ts, n.uid`, [key, uid]);
  const out = new Map<string, Row>();
  for (const r of rows) {
    const note = { uid: r.note_uid, item_uid: r.note_item_uid, versions: r.note_versions };
    const cur = out.get(r.uid);
    if (cur) cur.notes.push(note);
    else out.set(r.uid, { uid: r.uid, id: r.id, title: r.title, status: r.status, developer: r.developer, notes: [note] });
  }
  return [...out.values()];
}

/** Repos the project's items name, and which one each app's items use most. */
export async function repoChoices(d: Db, key: string): Promise<RepoChoices> {
  const rows = await d.query(
    `select coalesce(extra->>'app', '') as app, extra->>'repo' as repo, count(*)::int as n from items
      where project = $1 and coalesce(extra->>'repo', '') <> '' group by 1, 2`, [key]);
  const tally = (counts: Map<string, number>, k: string, n: number) => counts.set(k, (counts.get(k) ?? 0) + n);
  const top = (counts: Map<string, number>) => [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
  const spellings = new Map<string, Map<string, number>>();
  const perApp = new Map<string, Map<string, number>>();
  const overall = new Map<string, number>();
  for (const r of rows) {
    const k = repoKey(r.repo);
    if (!k) continue;
    tally(spellings.get(k) ?? spellings.set(k, new Map()).get(k)!, r.repo.trim(), r.n);
    if (r.app) tally(perApp.get(r.app) ?? perApp.set(r.app, new Map()).get(r.app)!, k, r.n);
    tally(overall, k, r.n);
  }
  const spelled = (k: string) => top(spellings.get(k)!)!;
  const usual = top(overall);
  return {
    repos: [...spellings.keys()].sort().map(spelled),
    byApp: Object.fromEntries([...perApp].map(([app, counts]) => [app, spelled(top(counts)!)])),
    usual: usual ? spelled(usual) : null,
  };
}

/** App and section values already used in the project, for pickers. */
export async function choices(d: Db, key: string) {
  const rows = await d.query(
    `select distinct extra->>'app' as app, extra->>'section' as section from items
      where project = $1 and coalesce(extra->>'app', '') <> '' order by 1, 2`, [key]);
  const apps: Record<string, string[]> = {};
  for (const r of rows) {
    apps[r.app] ??= [];
    if (r.section) apps[r.app].push(r.section);
  }
  return apps;
}

/** Classes already used in the project, for the class picker. */
export async function classChoices(d: Db, key: string): Promise<string[]> {
  const rows = await d.query(
    `select distinct extra->>'class' as class from items where project = $1 and coalesce(extra->>'class', '') <> '' order by 1`, [key]);
  return rows.map((r) => r.class);
}

/** Tags already used in the project, for the tag picker and filter, each in its first spelling. */
export async function tagChoices(d: Pick<Db, "query">, key: string): Promise<string[]> {
  const rows = await d.query(
    `select distinct lower(t) as k, t from items, jsonb_array_elements_text(case when jsonb_typeof(extra->'tags') = 'array' then extra->'tags' else '[]' end) t
      where project = $1 order by k, t`, [key]);
  return tagList(rows.map((r) => r.t));
}

/** The page adds live PR statuses, keyed by link uid. */
export type ItemView = NonNullable<Awaited<ReturnType<typeof item>>> & { prs?: Record<string, PrStatus>; git?: GitFacts; pluginNotices?: string[];
  /** What a stage or deploy would wait on. */
  waits?: WaitLine[] };

const versionOf = (n: Row) => Number(n.meta?.version ?? 1);

/** The current request (highest version), every version newest first, the last
 * triaged version, and whether the current one went past triage untriaged. */
export function requestView(notes: Row[], status: string) {
  const versions = [...notes].sort((a, b) => versionOf(b) - versionOf(a) || b.n - a.n);
  const current = versions[0] ?? null;
  const lastTriaged = versions.find((v) => v.meta?.triaged) ?? null;
  const untriaged = !!current && PAST_TRIAGE.includes(status) && !current.meta?.triaged;
  return {
    request: current,
    requestVersions: versions,
    triagedVersion: lastTriaged ? versionOf(lastTriaged) : null,
    untriaged,
  };
}

export function bounceCount(history: Row[]): number {
  return history.filter((h) => h.to_status === "qa-rejected" || (h.from_status === "in-qa" && h.to_status === "in-progress")).length;
}

async function withHistory(d: Db, rows: Card[]) {
  const out = [];
  for (const c of rows) {
    const history = await d.query("select * from status_history where project = $2 and item_uid = $1 and field is null order by n", [c.uid, c.project]);
    const links = await d.query(
      "select * from notes where project = $2 and item_uid = $1 and kind = 'link' and meta->>'type' in ('preview', 'qa-handoff') order by n", [c.uid, c.project]);
    const entered = [...history].reverse().find((h) => h.to_status === c.status)?.ts ?? c.created;
    out.push({ ...c, bounces: bounceCount(history), links, entered, history });
  }
  return out;
}

export async function qaQueue(d: Db, key: string, me: string, f: BoardFilters = {}) {
  const all = await withHistory(d, await cards(d, key, "and i.status in ('ready-for-qa', 'in-qa', 'qa-rejected')"));
  const counts = tabCounts(all.filter((r) => r.status !== "qa-rejected"), f, me);
  const rows = filterCards(all, f, me);
  const ready = rows.filter((r) => r.status === "ready-for-qa").sort((a, b) => a.entered.localeCompare(b.entered));
  const inQa = rows.filter((r) => r.status === "in-qa")
    .sort((a, b) => Number(b.qa_assignee === me) - Number(a.qa_assignee === me) || a.entered.localeCompare(b.entered));
  // What I sent back and is still waiting on a fix, whatever the filters.
  const awaitingFix = all.filter((r) => r.status === "qa-rejected" && [...r.history].reverse().find((h) => h.to_status === "qa-rejected")?.by === me);
  return { ready, inQa, awaitingFix, counts };
}

export async function deployPlan(d: Db, key: string, me = "", f: BoardFilters = {}) {
  const allReady = await cards(d, key, "and i.status = 'ready-to-deploy'");
  const allPrepping = await cards(d, key, "and i.status = 'qa-approved'");
  const allDeployed = await cards(d, key, "and i.status = 'deployed'");
  const ready = filterCards(allReady, f, me);
  const prepping = filterCards(allPrepping, f, me);
  const deployed = filterCards(allDeployed, f, me);
  const all = await d.query("select id, status from items where project = $1", [key]);
  const complete = new Set(all.filter((r) => COMPLETE.includes(r.status)).map((r) => r.id));
  const ids = new Set(all.map((r) => r.id));
  const checksFor = async (uids: string[]): Promise<Row[]> => uids.length
    ? d.query("select c.*, i.id as item_id, i.title as item_title from checks c join items i on i.uid = c.item_uid and i.project = c.project where c.project = $2 and c.item_uid = any($1::text[]) order by i.created, i.id, c.n", [uids, key])
    : [];
  const readyChecks = await checksFor([...ready, ...prepping].map((r) => r.uid));
  const allAfter = (await checksFor(allDeployed.map((r) => r.uid))).filter((c) => c.timing === "post-deploy" && c.status !== "done");
  const stillToDo = allDeployed.filter((it) => allAfter.some((c) => c.item_uid === it.uid));
  const after = allAfter.filter((c) => deployed.some((it) => it.uid === c.item_uid));
  const warn = (c: Row): Row => ({
    ...c, warning: c.kind === "prereq-branch" && c.payload && ids.has(c.payload) && !complete.has(c.payload) ? "not deployed" : null,
  });
  const kindOrder = (c: Row) => CHECK_KINDS.indexOf(c.kind as (typeof CHECK_KINDS)[number]);
  // Each ticket's checks: pre before post, then in the order a deploy runs them.
  const ticketOf = (it: Card) => ({
    item: it,
    checks: readyChecks.filter((c) => c.item_uid === it.uid).map(warn)
      .sort((a, b) => Number(a.timing !== "pre-deploy") - Number(b.timing !== "pre-deploy") || kindOrder(a) - kindOrder(b) || a.n - b.n),
  });
  const afterByTicket = deployed
    .map((it) => ({ item: it, checks: after.filter((c) => c.item_uid === it.uid) }))
    .filter((t) => t.checks.length);
  const byTicket = ready.map(ticketOf);
  const prepByTicket = prepping.map(ticketOf);
  const counts = tabCounts([...allReady, ...allPrepping, ...stillToDo], f, me);
  return { ready, afterDeploy: after, byTicket, prepByTicket, afterByTicket, counts };
}

/** What a stage or deploy of the item would wait on now, one line per unresolved edge. */
export async function itemWaits(d: Pick<Db, "query">, project: string, itemUid: string): Promise<WaitLine[]> {
  return waitLines(await unresolvedEdges(d, project, itemUid));
}
