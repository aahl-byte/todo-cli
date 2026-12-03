# todo

A CLI tool for managing a project's structured todo store — a **`.TODO/`**
directory — from the command line: pull an item, move it through its lifecycle,
or add notes, while keeping its files' comments and structure intact.

It defaults to `./.TODO` in the current working directory, so it works in any
project. Each item lives in its own directory, and each note, dev-log entry and
task phase in its own file, so a command reads and rewrites only what it
touches, however large the project grows. Every write is atomic (temp file +
rename), and comments are preserved via `ruamel.yaml`'s round-trip API.

A project still on the older single-file `TODO.yaml` is converted on the first
`todo` command — see [Migration](#migration-from-todoyaml).

## Installation

Requires Python 3.9+.

```bash
pip install git+https://github.com/aahl-byte/todo-cli.git
```

Or for local development, an editable install from a clone:

```bash
pip install -e /mnt/rain/git/todo   # `pyenv rehash` if using pyenv
```

Either way puts a `todo` command on your PATH. Then install the companion agent
skill:

```bash
todo init   # copies the skill to ~/.agents/skills/todo and symlinks ~/.claude/skills/todo
```

`todo init` is idempotent and won't clobber an existing real file/dir at the
symlink path without `--force`.

## Lifecycle

Move an item along as your relationship to it changes:

| status        | meaning                              | set it with        |
|---------------|--------------------------------------|--------------------|
| `todo`        | not started (default for new items)  | `todo reopen <q>`  |
| `in-triage`   | you're writing a plan / scoping it   | `todo triage <q>`  |
| `in-progress` | you're actively building it          | `todo start <q>`   |
| `review`      | awaiting user review (purple)        | `todo review <q>`  |
| `blocked`     | can't proceed (red)                  | `todo block <q> <reason>` |
| `done`        | complete (stamps `completed`)        | `todo done <q>`    |
| `deferred`    | parked off the main path             | `todo defer <q>`   |
| `cancelled`   | never going to happen (dim red)      | `todo cancel <q> <reason>` |

`review` and `blocked` are special states an item enters on demand — not every
item passes through them. In a TTY the list/get views colorize each status
(purple for `review`, red for `blocked`).

`done` and `cancelled` are the terminal pair: both drop out of `todo list`.
Only `done` stamps `completed`.

Each status files the item into a folder of `.TODO/`: `DEFERRED/` for
`deferred`, `CANCELLED/` for `cancelled`, and `OPEN/` for everything else.
`done` items stay in `OPEN/` until `todo archive` flags them `archived` and moves them to
`ARCHIVED/`; it flags `cancelled` items too, leaving them in `CANCELLED/`. In a synced store the flag syncs: archived items leave the dashboard's Shipped
column (its **clear** button archives them, and cancelled items, from the dashboard), and reopening one unarchives it.
`todo list` reads only `OPEN/`, so parked and finished work costs nothing;
`--all` and `--status` read every folder.

## Child tasks

An item can own a list of **child tasks**, each with its own status from the same
eight above — for breaking an item into trackable pieces without spawning extra
top-level items or overloading notes:

```bash
todo task add sub-tasks "split status.py"   # echoes the new task's id, e.g. [1]
todo task start sub-tasks 1      # move task 1 → in-progress
todo tasks sub-tasks             # list tasks with their [id]s
```

Each task and note carries a **constant per-item id** (a serial that's unique
within the item — two items can both have a task `[2]`). References are by id,
not list position, so an id never shifts when a sibling is removed or the phase
re-sort reorders the list.

The item's own `status` stays manual. A derived **`calc-status`** field is
auto-maintained from the tasks (all `done` → `done`; any `in-progress` →
`in-progress`; etc.) and is purely informational — `archive`, `--status`
filtering, and done-hiding still key on the manual `status`. How the individual
task statuses are visualized (e.g. colored dots) is left to the web TODO drawer.

Tasks can also carry an optional **`phase`** number (`--phase N` on add, or
`todo task phase <item> <id> <N>`). Tasks auto-sort by phase — phase 1, 2, … then
unphased — so you can stage an item's work and read it back in order; a task's
`[id]` stays constant no matter where the sort places it. Re-phasing a task drops
it to the bottom of its new phase. (The item-level `super-phase` field is a
separate, passive cross-item grouping; phasing the *work* lives in child tasks.)

Within a phase, order is yours to set with `todo task move`:

```bash
todo task move sub-tasks 3 --top       # first among its phase-mates
todo task move sub-tasks 3 --bottom    # last among them
todo task move sub-tasks 3 --after 7   # next to task 7 — adopting task 7's phase
```

`--before`/`--after` re-phase the moved task to match its new neighbour, since
the phase sort would otherwise put it straight back.

## Notes vs. dev log

Two separate sequences hang off an item, each with its own id space:

- **`notes`** hold context — the why, the decision, the gotcha, a pointer to the
  design doc. Written as Markdown, and worth re-reading later.
- **`log`** holds the dated development trail — what you tried, what broke, what
  you swapped for what. It keeps the running commentary from crowding out the
  notes.

```bash
todo log  sub-tasks "swapped the regex for a real parser"
todo logs sub-tasks -n 5     # last 5 entries, oldest first
todo unlog sub-tasks 3
```

`todo get` prints every note but only the last 3 log entries, with a `… N
earlier` marker; `todo get <q> --log` shows the whole trail.

## Usage

`<query>` matches an id or part of a title, **case-insensitively** (exact id →
exact title → substring); an ambiguous query lists the candidates.

```bash
todo list [--status S] [--all]   # list items (hides done/cancelled by default)
todo list -g                     # active items across every linked project (grouped)
todo get <query> [--log]         # show one item in full (--log: whole dev log)
todo triage <query>              # → in-triage  (planning)
todo start  <query>              # → in-progress (developing)
todo review <query>              # → review     (awaiting user review)
todo block  <query> <reason>     # → blocked    (can't proceed; reason posted as a comment)
todo done   <query>              # → done       (stamps completed)
todo defer  <query>              # → deferred
todo cancel <query> <reason>     # → cancelled  (terminal, like done; reason posted as a comment)
todo reopen <query>              # → todo
todo status <query> <status>     # set any status explicitly
todo note   <query> <text...>    # append a note
todo notes  <query>              # list notes with their [id]s
todo renote <query> <id> <text...> # replace a note's text, keeping its id
todo unnote <query> <id>         # remove note by id
todo log    <query> <text...>    # append a dated dev-log entry
todo logs   <query> [-n N]       # show the dev log, oldest first
todo unlog  <query> <id>         # remove a log entry by id
todo tasks  <query>              # list an item's child tasks with their [id]s
todo task add <query> "<title>" [--phase N]   # add a child task (status: todo)
todo task start  <query> <id>    # task → in-progress (triage/review/block/defer/done/reopen too)
todo task status <query> <id> <S> # set a task's status explicitly
todo task phase  <query> <id> <N> # set/clear a task's phase (N, or "none")
todo task move   <query> <id> [--top|--bottom|--before ID|--after ID]  # reorder within a phase
todo task title <query> <id> <title...>  # retitle a task
todo task rm <query> <id>        # remove task by id
todo add    "<title>" [--request TEXT [--url U]] [--app A] [--section S]   # add an item
todo comment|ask <query> <text...> [--re ID]  # comment (@mentions) | clarification question; --re: in question ID's thread
todo answer <query> <id> <text...>        # answer a clarification
todo updates <query> [--ack]              # notes, answers and log entries you haven't acknowledged
todo ack <query> n<id>|l<id>...           # acknowledge notes and questions (n) or log entries (l)
todo url    <query> <url> [--type T] [--label L]   # attach a PR/preview/QA-handoff link
todo branch [add|rm] <query> [<name>]     # an item's branches: show, add or drop one
todo doc add <query> <file> [--name N]    # copy a file into the item's docs (replaces a same-named one)
todo doc rm|path <query> <name>           # delete a doc, or print its path to edit in place
todo docs <query>                         # list an item's docs
todo deps [<query>] [--from-checks] [--json]   # what an item needs and what needs it, from git (--json for scripts)
todo needs <query> [<ref>] [--in B] [--because T]   # list, or record a dependency git can't see
todo needs rm <query> <id>                # remove a dependency you recorded
todo refresh [<query>]                    # recompute git facts and run plugins now
todo plugins <query>                      # what each plugin attached, skipped or failed on an item
todo plugin list|add|set|rm|test|run ...  # a repo's plugins and their instances
todo plugin enable|disable <plugin>       # switch a shipped plugin on or off for a repo
todo plugin deploy-branches [<b>...]      # show or set a repo's deploy branches (--add, --remove, --clear)
todo connection list|add|auth|test ...    # endpoints plugins call, and this host's secrets
todo assign <query> [--dev H] [--qa H]    # people fields ("none" clears)
todo history <query>                      # status transitions
todo check add <query> <kind> "<title>" [--payload P] [--post]   # deployment check
todo check done|reopen <query> <id> [D|S|P...]   # tick/untick per environment (all when none named)
todo check rm <query> <id>                 # and `todo checks <query>` to list
todo deploy-plan                          # every check the next deploy needs
todo request|ready-qa|qa|approve|stage|deploy <query>   # team statuses (--force: see Team workflow)
todo request <query> --text "<text>" [--url U]   # post a new request version
todo set <query> priority low|medium|high|urgent|critical
todo set <query> app|section <value|none>
todo tag|untag <query> <tag...>          # free-text tags; each change lands in history
todo list --tag T [--status S]            # items with every given tag
todo phase <query> <N> ["<title>"]        # name a phase of the item's tasks
todo relate|unrelate <query> <other>      # related work, shown on both items
todo jira link|unlink <query> <KEY...>    # Jira tickets this item covers
todo jira refresh <query>                 # re-read its tickets from Jira now
todo reject <query> <text...>             # review/QA → qa-rejected with a required comment
todo list --mine                          # where I'm developer or QA
todo login <url> | whoami | sync | inbox   # team server
todo link --remote <url> [--project KEY]  # sync this store with a team server
todo archive                     # archive done and cancelled items (synced; clears Shipped)
todo move <query> --to <key|path>  # move an item, whole, to another store and its server project
todo migrate [-g]                # rewrite files the fast YAML loader rejects
todo link   [--name <key>]       # move todos to the global store (~/.todo), via a symlink
todo unlink                      # move the global store back into ./.TODO
todo projects                    # list all global-stored projects
todo init                        # install the todo skill on this machine
```

`--dir <path>` (on either side of the command) overrides the default `./.TODO`.
It takes the `.TODO` directory itself or a project directory holding one.

### Global store (opt-in)

`./.TODO` committed in-repo is the default. `todo link` instead moves the store
to `~/.todo/projects/<key>/.TODO` and leaves a **symlink** at `./.TODO`
(gitignored). Because reads and writes follow the symlink, the CLI and web
drawer keep working unchanged. It's handy for repos that can't host a committed
store, and it lets **git worktrees share one list** — a worktree without a local
`.TODO` resolves to the primary checkout's linked store. `todo unlink` moves the
store back into a real directory. There is no pointer-file fallback: if the OS
can't create a symlink (e.g. Windows without Developer Mode), `link` reports the
error and changes nothing.

Once you've linked a few repos, **`todo list -g`** (`--all-projects`) gives one
cross-project view: every linked project's active items (`in-progress`,
`blocked`, `review`), grouped by project. It only sees linked projects — an
in-repo `.TODO` that was never `todo link`ed won't appear. `--status S`
narrows to one status across all projects; `--all` widens to every item
(including `done`).

## Team workflow

A store synced with a team server (see [Syncing](#syncing-with-a-team-server))
follows the full ticket lifecycle:

```
requested → in-triage → todo → in-progress ⇄ review → ready-for-qa → in-qa
          → qa-approved → ready-to-deploy → deployed
```

QA approval (`todo approve`) parks an item in `qa-approved` while its deploy is
prepared: PRs merged to staging, migrations and env vars recorded as deployment
checks. `todo stage` then marks it `ready-to-deploy`.

QA sends work back with `todo reject <q> "<what failed>"`, which needs the
comment and parks the item in `qa-rejected`. Change requests on an item in
`review` go back the same way. Its developer takes it back with
`todo start`, or returns it to `in-triage` when the scope was wrong. An agent parks finished work in `review`; only a person moves it to
`ready-for-qa`, unless they ask the agent to, which passes `--force` and is
recorded as forced. `--agent`/`--human` override the detection
(`$CLAUDECODE`, `$TODO_VIA`).

`todo stage` and `todo deploy` also refuse while the item waits on an
unresolved dependency (see [Git facts](#git-facts)); `--force` goes past it and
history records it.

```bash
todo add "Safari login fails" --request "PM's original description"   # → requested
todo assign safari --dev dana --qa quinn
todo ask safari "Does this affect Safari 17?"     # open until answered
todo answer safari 2 "Only 16"
todo url safari https://github.com/x/y/pull/9 --type pr
todo check add safari db-script "add sessions index" --payload db/0042.sql
todo check add safari env-var "SESSION_TTL" --post
todo ready-qa safari && todo qa safari && todo approve safari   # → qa-approved
todo stage safari                                 # PRs merged, checks recorded → ready-to-deploy
todo deploy-plan                                  # what the next deploy needs
todo deploy safari                                # refused while pre-deploy checks are pending
```

Notes carry a kind: `context` (default), `ticket-request`, `comment` (with
`@mentions`), `qa-rejection`, `link`, `clarification`. Every note, log entry
and status change records who made it and whether a person or an agent did.

A request is a series of versions. The current one freezes when the item leaves
`requested`; `todo request <item> --text "<text>"` posts the next version and sends the
item back to `requested` for triage. `todo get` shows the current version and
marks it `(untriaged)` when work began without triaging it.

### Jira tickets

```bash
todo jira link safari CNS-123 CNS-456    # this item covers both tickets
todo jira unlink safari CNS-456
todo jira refresh safari                 # after moving a ticket in Jira
```

The keys live in the item's `jira:` list, which syncs like any other field. An
item can hold several keys, and one key can sit on items in several projects.
On a server whose project polls Jira, through the bridge or the `jira-issue`
plugin (see [server/README.md](server/README.md#jira-bridge)), each newly linked ticket's
summary and description are appended once to the item's request, as a
`## CNS-123 · <summary>` block between `---` separators, and the ticket's
comments arrive as comment notes. The append follows the request-version rules:
a frozen request gets a new version, which sends the item back to `requested`.
Jira's status never moves a linked item; `todo get` shows it next to each key.
The server re-reads linked tickets at each poll; `todo jira refresh <query>` has
it re-read the item's tickets now, storing what a poll would, and prints their
statuses. It changes nothing in Jira, and exits non-zero, with a one-line
reason, when the item links no ticket or Jira can't be read.

### Actions

An Action calls a URL for an item: a REST endpoint, or Watchtower to start (or
reuse) a Claude session in the item's repo. Define them on the project's
settings page; each fires by hand or on the status moves it lists.

```bash
todo actions                 # the project's Actions
todo action safari agent     # run one on an item
```

A `server` Action is sent by the team server, whoever made the move. A `cli`
Action is sent by the `todo` process that made the move, so use it for an
endpoint only your machine can reach. Each run leaves a line in the item's dev
log. Design: [docs/plans/2026-10-08-actions-design.md](docs/plans/2026-10-08-actions-design.md).

Each sync tells the server which folder the CLI runs in and that folder's git
remote, so a Watchtower Action's folder can be `{{item.dir}}`: the checkout of
the item's repo, which follows the folder when you rename it. A Watchtower Action
can also resume the item's last stopped session, with a separate prompt for a
live or resumed session; the item page shows each session's state.

## Branches, docs and git facts

An item lists the branches its work lives on (`branches:` in `TODO.yaml`):
`todo branch add <q> feat/x`, `todo branch rm`, or `todo set <q> branch` to
replace the list.

### Docs

An item keeps its documents in `<item>/docs/`, with a `.meta.yaml` sidecar
recording who added each one and when. They sync with the item, and the item
page renders Markdown, HTML, JSON and code (YAML, CSS and the rest), with
upload, replace and delete. `todo doc add` copies a file in, `todo doc path`
prints where one lives for editing in place, and `todo docs` lists them.

### Git facts

From git alone, todo works out where each item branch landed, which open
branches depend on others, and which conflict or overlap. `todo get` shows them
as a `git:` block, `todo list` flags `waits on <id>`, and `todo deps <q>`
prints them with their evidence.

- **Landed in:** each repo has deploy branches, such as `staging` and `main`,
  set on the server's Settings → Automation or with
  `todo plugin deploy-branches staging main`. A branch is in one once its PR's
  merge commit (or its last head, with no PR) is an ancestor of that branch's
  tip, so the fact survives deleting the branch.
- **Depends on:** B depends on A when B carries commits of A that B's target
  doesn't have yet, or when B's PR is based on A's branch. The edge resolves
  once A lands in B's target. Whichever merges second merges the other in.
- **Target:** B's target is its open PR's base, followed through other items'
  branches to the first branch no open item owns; with no open PR, the first
  deploy branch, else the default. In a repo with no deploy branches, a PR based
  on a branch like `staging` gets a hint that blocks nothing: if `staging` is
  long-lived, make it a deploy branch. Beside deploy branches, a base nothing
  tracks blocks until it's a deploy branch, added to an item, or the PR is
  retargeted.
- **By hand:** `todo needs <q> <ref>` records what git can't see. `ref` is a
  GitHub PR URL (any repo), `branch:<name>`, or another item. A PR lands once
  merged; with `--in staging`, once its merge commit is in staging. It blocks
  like any other edge and syncs as a note. `todo needs <q>` lists them;
  `todo needs rm <q> <id>` removes one you recorded, never a plugin's.
- **Conflicts and overlaps** are hints and never block. Conflicts come from
  `git merge-tree` (git 2.38+) in the CLI only.

The CLI computes facts during each sync round for branches whose tips moved,
and posts them to the server; the server computes its own through GitHub.

## Plugins

A plugin attaches things to items from outside todo: links, dependency edges,
docs, dev-log lines, comments and request versions. It never changes an
item's fields or status. The same plugin runs in the CLI and on the server.

What a repo runs is its **plugin config**, which todo keeps: the server on a
synced store, edited on Settings → Automation; `.TODO/.plugins.yaml` on a
local-only store. Nothing is read from the repo itself.

- **Shipped plugins:** `pr-link` (on for every repo: each item branch's PR),
  `vercel-preview`, `db-request`, `rest`, `watchtower-session`,
  `jira-transition`, `jira-status-transitions` and `jira-issue`. Switch one on with its switch on
  Settings → Automation, or `todo plugin enable <name>`.
- **Custom plugins** are YAML steps, or a JavaScript `run()` in a sandbox,
  added on Settings → Automation, which checks the YAML as it's typed.
  `todo plugin test <name> <q> --draft plugin.yaml` dry-runs a draft from a
  file against an item, with the code file its `code:` names beside it.
- **Instances:** each configured use of a plugin is an instance, with its own
  triggers (status moves, push, pr, deployment, manual), settings and dry-run
  switch. Edit them under the server's Settings → Automation, or with
  `todo plugin add|set|rm`. There `jira-transition` reads as the Jira
  bridge's trigger table, one trigger per instance and the first that fits a
  move winning; `jira-status-transitions` reads as the same table turned
  around, one rule per instance: when a linked Jira issue moves between two
  Jira statuses while the item sits in the rule's todo status, the item moves
  as the Jira user who moved the issue, with the rule's note (a `qa-rejection`
  note on a move to `qa-rejected`); and `watchtower-session` and `rest` read as Actions, one
  button per instance. Beside a `watchtower-session` button, the item page
  and board show the state of the item's session, read through the repo's
  `watchtower` connection.
- **Moving over:** a row whose job the Jira bridge or an Action does today
  offers to move it into its plugin, and back, in one step that leaves only
  one of them doing it.
- **Connections** are the endpoints plugins call. A repo's config declares its
  own; the host declares host-wide ones. On the server those are the project's
  own, set on Settings → Automation with their tokens (the server's
  environment can give defaults); in the CLI, `todo connection add`. Host
  connections and their secrets go only to shipped plugins, and a CLI never
  receives the server's. A custom plugin gets the repo's connections, and
  `github` without the host's token.
  `todo connection auth <name> [--repo owner/name] [--server]` stores a secret;
  a repo connection gets it only while it points where the secret was given.
- **Where it runs:** each instance runs on one host. The server runs whatever
  it can reach and authorize; the rest run in the CLI of a developer with the
  repo checked out, after the command prints. A CLI never starts a command a
  connection from the server's config names.

A local-only store's `.TODO/.plugins.yaml` holds one map per repo, with code
files under `.TODO/.plugins/<owner>/<name>/`:

```yaml
acme/web:
  track: [staging, main]
  connections:
    hooks: {http: {url: "https://hooks.example.com", auth: bearer}}
  plugins:
    vercel-preview: {use: shipped}
    notes-link: {on: [manual], attach: [{link: {type: other, url: "https://notes.example/{{item.id}}"}}]}
  instances:
    vercel-preview: [{id: web, name: Web, settings: {project: prj_1, team: team_1}}]
```

Without `node` on PATH the CLI skips plugins with one notice. Design:
[docs/plans/2026-10-27-server-owned-plugins-design.md](docs/plans/2026-10-27-server-owned-plugins-design.md).

## Syncing with a team server

The server in [`server/`](server/README.md) is the source of truth, and each
developer's `.TODO/` is a cache. It works offline.

```bash
todo login https://todo.example.com            # approve the code it shows in your browser
todo link --remote https://todo.example.com --project web
```

`todo login` prints a code and a dashboard link. Open it signed in, check the
code matches, and approve: the CLI collects a token of its own, so nothing
secret is typed or lands in shell history. `todo login <url> --token` asks for
a token instead (hidden), for servers that predate this. Each login is its own
token, listed under *command lines* in the dashboard menu, where it can be
revoked. Running `todo login` again keeps the saved token while it still
works; `--new` signs in afresh.

After that, every command syncs before it runs and pushes after. A round
compares the items a command touched with the last-synced snapshot, and every
item at most every five minutes, so edits made outside the CLI sync too; `todo
sync` checks every item at once. Commands lock only the items they name, and
one round at a time runs for the store. A write that lost to a newer change from someone else is
rejected; the CLI takes the server's value and records it in the dev log
(`sync: offline status → review not applied; quinn set in-qa at 14:02`).

- `todo updates <query>` lists what you haven't acknowledged on one item. You and your
  agent (`--agent`) acknowledge separately, and the dashboard marks entries no
  agent has seen.
- `todo sync` runs a round over every item now and lists anything still unpushed.
- `todo inbox` shows your mentions, rejections, questions and hand-offs.
- `TODO_OFFLINE=1` skips syncing for a command.
- A command whose changes the server turned down exits 4 after running.

### Typical flow

```bash
todo get skill-todo                       # read what it asks for
todo triage skill-todo                    # I'm writing the plan
todo note skill-todo "plan in docs/plans/2026-06-23-foo.md"
todo start skill-todo                     # I'm building it
todo log skill-todo "ruamel re-folds long scalars; rstrip per line"
# …work…
todo note skill-todo "shipped in <commit>; covered by tests"
todo done skill-todo                      # finished + verified
```

## .TODO layout

```
.TODO/
  OPEN/                       # every status not filed below (done/deployed until archived)
    skill-todo/               # one directory per item, named by its id
      TODO.yaml               # the item's own fields
      phase-1/TASKS.yaml      # child tasks per phase, in order
      unphased/TASKS.yaml
      notes/2026-06-23T18-02-11.114Z-1.md      # one note per file: {timestamp}-{id}.md
      devlogs/2026-06-23T18-05-40.902Z-1.md    # one dev-log entry per file
      history/2026-06-23T18-06-00.000Z-1.yaml  # one status transition per file
      checks/CHECKS.yaml                       # deployment checks
      docs/                                    # the item's documents, plus a .meta.yaml sidecar
      git.yaml                                 # git facts (derived; never synced as ops)
  .sync/                      # only in a synced store: config, snapshot, outbox
  DEFERRED/
  CANCELLED/
  ARCHIVED/                   # done/deployed items, after `todo archive`
```

An item's `TODO.yaml`:

```yaml
id: skill-todo            # stable short slug (kebab-case); matches the directory
title: a one-line summary
type: feature             # bug | feature | refactor | question
status: in-progress       # see lifecycle above; decides the folder
priority: medium          # high | medium | low
super-phase: null         # optional cross-item grouping (passive)
created: 2026-06-23T17:41:40.683Z
completed: null           # ISO timestamp once done, else null
calc-status: in-progress  # DERIVED from tasks; omitted when there are none
uid: 01K...               # stable identity for sync
creator: pat              # people fields
developer: dana
qa_assignee: quinn
jira: [CNS-123]           # linked Jira tickets (`todo jira link`)
```

A `TASKS.yaml` holds one flow map per task; the phase comes from the directory:

```yaml
tasks:
  - {id: 1, uid: 01K..., title: split status.py, status: done}
  - {id: 2, uid: 01K..., title: rollup render, status: in-progress}
```

Notes and dev-log entries are Markdown files: the text first, then a metadata
block (`uid`, `kind`, `author`, `via`, plus kind-specific keys such as `url` or
`state`) in a trailing `<!--todo … -->` comment that Markdown renderers hide, so
a collapsed note shows its first line of content. A file without the block is a
plain context note; older files with leading `---` front matter still read and
are rewritten once per store. The filename carries the timestamp (`:` written as
`-`) and the constant per-item id.

Other keys in an item's `TODO.yaml` (`description`, `acceptance`, `depends_on`,
…) are preserved untouched on round-trip — the CLI only manages the fields
above.

### Migration from TODO.yaml

The first `todo` command in a project with a `TODO.yaml` and no `.TODO/`
converts it:

- Each item goes to the folder its status selects. Items from `ARCHIVE/TODO/`
  go to `ARCHIVED/` or `CANCELLED/`; a colliding id gets a `-2` suffix.
- Legacy notes have no timestamp, so their filenames take the item's `created`.
- The old files are deleted if git tracks them, otherwise kept in
  `.TODO/.migrated/`.
- A gitignored `TODO.yaml` gets `.TODO` gitignored too.
- A linked `./TODO.yaml` symlink becomes a `./.TODO` symlink into the converted
  global store.

## Gotchas

- The CLI re-reads each file fresh on every mutation and writes atomically, so
  it's safe to run alongside another writer (e.g. a web UI editing the same
  store). Worst case under a true simultaneous write is one clobbered edit, not
  corruption.
- `done` stamps `completed` with the current ISO time; moving off `done` clears
  it. Don't mark `done` until the work is actually verified. `cancelled` stamps
  nothing — nothing was completed.
