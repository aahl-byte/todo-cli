// The poller's pass over issues that items link through their `jira` field.
// A newly linked issue is appended once to its item's request, as a block of
// its own; every linked issue's comments mirror onto each item linking it, and
// its Jira status onto the link. The item's status never follows Jira here.
import type { Db } from "../db";
import { applyOps, type Actor, type Op } from "../apply";
import { ulid } from "../ulid";
import { adfToMarkdown } from "./adf";
import type { JiraClient } from "./client";
import { jiraConfig } from "./config";
import { commented, jiraUid } from "./inbound";
import { mediaRef, mirrorAttachments } from "./media";
import { appendTicketBlock, hasTicketBlock, ticketBlock } from "./ticket-block";

export { appendTicketBlock, hasTicketBlock, ticketBlock };

type Person = { accountId?: string; displayName?: string } | null | undefined;

export interface LinkedResult { backfilled: number; comments: number; files: number }

const BRIDGE: Actor = { handle: "jira-bridge", unconditional: true, bridge: true };
const CHUNK = 50;

/** The issues for `keys`, fetched by `key in (…)`. Keys Jira can't show (deleted,
 * moved, no permission) are skipped. */
export async function linkedIssues(jira: JiraClient, keys: string[], fields: string[],
                                   search: (jql: string) => Promise<any[]>): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < keys.length; i += CHUNK) {
    const chunk = keys.slice(i, i + CHUNK);
    try {
      out.push(...await search(`key in (${chunk.join(",")})`));
    } catch {
      // One unknown key fails the whole search; fetch the chunk one by one.
      for (const key of chunk) {
        try {
          out.push(await jira.call("GET", `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields.join(",")}`));
        } catch (e) {
          console.error(`jira ${key}: ${(e as Error).message}`);
        }
      }
    }
  }
  return out;
}

interface Mirror {
  since: Date | null;
  comments: (issue: any) => Promise<any[]>;
  meet: (p: Person) => Promise<void>;
}

export async function syncLinked(db: Db, jira: JiraClient, project: string, opts: Mirror & {
  fields: string[];
  search: (jql: string) => Promise<any[]>;
}): Promise<LinkedResult> {
  const links = await fieldLinks(db, project);
  if (!links.length) return { backfilled: 0, comments: 0, files: 0 };
  return mirrorIssues(db, jira, project, links, await linkedIssues(jira, keysOf(links), opts.fields, opts.search), opts);
}

/** Each fetched issue's status, attachments, request block and comments onto the links naming it. */
async function mirrorIssues(db: Db, jira: JiraClient, project: string, links: any[], issues: any[], opts: Mirror):
    Promise<LinkedResult> {
  const out: LinkedResult = { backfilled: 0, comments: 0, files: 0 };
  await storeStatuses(db, project, links, issues);
  for (const issue of issues) {
    const f = issue.fields ?? {};
    const mine = links.filter((l) => l.jira_key === issue.key);
    const fresh = mine.filter((l) => !l.backfilled_at);
    // Jira bumps `updated` on every edit and comment, so an issue untouched
    // since the last pass has nothing new for links already backfilled.
    const unchanged = opts.since && f.updated && Date.parse(f.updated) < opts.since.getTime();
    if (unchanged && !fresh.length) continue;
    for (const who of [f.reporter, f.assignee]) await opts.meet(who);
    out.files += await mirrorAttachments(db, jira, project, jiraUid("item", issue.key), issue);
    for (const l of fresh) if (await backfill(db, project, l, issue)) out.backfilled++;
    const comments = await opts.comments(issue);
    for (const l of unchanged ? fresh : mine) {
      for (const c of comments) {
        await opts.meet(c.author);
        const r = await commented(db, { project, item_uid: l.item_uid }, c, issue.key, `${project}:${l.item_uid}`);
        if (r.handled && (r.results as any[])?.some((x) => x.status === "applied" && !x.duplicate)) out.comments++;
      }
    }
  }
  return out;
}

/** Only the linked issues' statuses, for a project whose tickets jira-issue mirrors. */
export async function syncLinkedStatuses(db: Db, jira: JiraClient, project: string, search: (jql: string) => Promise<any[]>): Promise<void> {
  const links = await fieldLinks(db, project);
  if (links.length) await storeStatuses(db, project, links, await linkedIssues(jira, keysOf(links), ["status"], search));
}

/** One item's tickets re-read from Jira now, onto every item in the project linking them:
 * their statuses, and with `mirror` all a pass mirrors. The item's statuses, and its keys Jira didn't return. */
export async function refreshLinked(db: Db, jira: JiraClient, project: string, itemUid: string, opts: {
  fields: string[];
  search: (jql: string) => Promise<any[]>;
  mirror?: Omit<Mirror, "since">;
}): Promise<{ statuses: Record<string, string | null>; unseen: string[] }> {
  const links = await db.query(
    `select * from jira_links where project = $1 and source = 'field' and jira_key in
       (select jira_key from jira_links where project = $1 and item_uid = $2 and source = 'field')
      order by linked_at, jira_key`, [project, itemUid]);
  const issues = links.length ? await linkedIssues(jira, keysOf(links), opts.fields, opts.search) : [];
  if (opts.mirror) await mirrorIssues(db, jira, project, links, issues, { ...opts.mirror, since: null });
  else await storeStatuses(db, project, links, issues);
  const mine = links.filter((l) => l.item_uid === itemUid);
  const seen = new Set(issues.map((i) => String(i.key)));
  return { statuses: Object.fromEntries(mine.map((l) => [String(l.jira_key), l.jira_status ?? null])),
           unseen: keysOf(mine).filter((k) => !seen.has(k)) };
}

const fieldLinks = (db: Db, project: string) =>
  db.query("select * from jira_links where project = $1 and source = 'field' order by linked_at, jira_key", [project]);
const keysOf = (links: any[]) => [...new Set(links.map((l) => String(l.jira_key)))];

/** Each link's `jira_status` from its issue, then each item's copy of them. */
async function storeStatuses(db: Db, project: string, links: any[], issues: any[]): Promise<void> {
  for (const issue of issues) {
    const status = issue.fields?.status?.name ? String(issue.fields.status.name) : null;
    for (const l of links.filter((l) => l.jira_key === issue.key && l.jira_status !== status)) {
      await db.query("update jira_links set jira_status = $4 where project = $1 and item_uid = $2 and jira_key = $3",
        [project, l.item_uid, l.jira_key, status]);
      l.jira_status = status;
    }
  }
  await recordStatuses(db, project, [...new Set(links.map((l) => String(l.item_uid)))]);
}

/** Append one item's issues that no pass has backfilled yet to its request;
 * the keys whose blocks it added. */
export async function backfillItem(db: Db, jira: JiraClient, project: string, itemUid: string, fields: string[],
                                   search: (jql: string) => Promise<any[]>): Promise<string[]> {
  const links = await db.query(
    `select * from jira_links where project = $1 and item_uid = $2 and source = 'field' and backfilled_at is null
      order by linked_at, jira_key`, [project, itemUid]);
  if (!links.length) return [];
  const added: string[] = [];
  for (const issue of await linkedIssues(jira, links.map((l) => String(l.jira_key)), fields, search)) {
    await mirrorAttachments(db, jira, project, jiraUid("item", issue.key), issue);
    for (const l of links.filter((l) => l.jira_key === issue.key)) if (await backfill(db, project, l, issue)) added.push(issue.key);
  }
  return added;
}

/** Append the issue's block to the item's request, unless a version already
 * holds it. The request-version rules apply as to any other edit. */
async function backfill(db: Db, project: string, link: any, issue: any): Promise<boolean> {
  const key = String(issue.key);
  const requests = await db.query(
    `select uid, text, meta from notes where project = $1 and item_uid = $2 and kind = 'ticket-request'
      order by coalesce((meta->>'version')::int, 1) desc, n desc`, [project, link.item_uid]);
  let added = false;
  if (!requests.some((r) => hasTicketBlock(String(r.text ?? ""), key))) {
    const f = issue.fields ?? {};
    const base = jiraConfig()?.baseUrl;
    const description = adfToMarkdown(f.description, await mediaRef(db, project, jiraUid("item", key), key, base));
    const block = ticketBlock(key, String(f.summary ?? key), description, base);
    const cur = requests[0];
    const opId = `jira:backfill:${project}:${link.item_uid}:${key}:${ulid()}`;
    const op: Op = !cur
      ? { op_id: opId, op: "create", entity: "note", uid: ulid(), item_uid: link.item_uid,
          data: { kind: "ticket-request", text: appendTicketBlock("", block), meta: {}, source: "jira" } }
      : cur.meta?.frozen
        ? { op_id: opId, op: "create", entity: "note", uid: ulid(), item_uid: link.item_uid,
            data: { kind: "ticket-request", text: appendTicketBlock(String(cur.text ?? ""), block),
                    meta: cur.meta?.url ? { url: cur.meta.url } : {}, source: "jira" } }
        : { op_id: opId, op: "set", entity: "note", uid: cur.uid, item_uid: link.item_uid,
            data: { text: appendTicketBlock(String(cur.text ?? ""), block) } };
    const [r] = await applyOps(db, project, [op], BRIDGE);
    if (r.status !== "applied" || r.rejected?.length) {
      console.error(`jira ${key}: request for ${link.item_uid} not updated: ${r.reason ?? r.rejected?.[0]?.reason}`);
      return false;
    }
    added = true;
  }
  await db.query("update jira_links set backfilled_at = now() where project = $1 and item_uid = $2 and jira_key = $3",
    [project, link.item_uid, key]);
  return added;
}

/** Each item's `extra.jira_status`: its linked issues' Jira statuses, so the CLI can show them. */
async function recordStatuses(db: Db, project: string, itemUids: string[]): Promise<void> {
  for (const itemUid of itemUids) {
    const links = await db.query("select jira_key, jira_status from jira_links where project = $1 and item_uid = $2 and source = 'field'",
      [project, itemUid]);
    const statuses: Record<string, string> = {};
    for (const l of links) if (l.jira_status) statuses[l.jira_key] = l.jira_status;
    const [it] = await db.query("select extra->'jira_status' as s from items where project = $1 and uid = $2", [project, itemUid]);
    if (!it || JSON.stringify(sorted(it.s ?? {})) === JSON.stringify(sorted(statuses))) continue;
    await applyOps(db, project, [{ op_id: `jira:status:${project}:${itemUid}:${ulid()}`, op: "set", entity: "item",
      uid: itemUid, item_uid: itemUid, data: { "extra.jira_status": Object.keys(statuses).length ? statuses : null } }], BRIDGE);
  }
}

const sorted = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
