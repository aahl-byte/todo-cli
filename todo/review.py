import json
import os
import sys
from pathlib import Path

from . import store, sync
from .remote import RemoteError, remote_for
from .util import die


def propose(root: Path, args) -> None:
    remote, project, it = _on_server(root, args.query)
    sections = _sections_from(args.sections, it["id"])
    results = _ask(lambda: remote.review_propose(project, it["uid"], sections, _who_runs()))["results"]
    for r in results:
        print(f'{r["outcome"]}: {r["section"]}' + (f' ({r["why"]})' if r.get("why") else ""))
    outcomes = {r["outcome"] for r in results}
    if "refused" in outcomes:
        die("Nothing was recorded, since a section was refused.", 1)
    if "denied" in outcomes:
        sys.exit(1)


def show(root: Path, args) -> None:
    remote, project, it = _on_server(root, args.query)
    review = _ask(lambda: remote.review(project, it["uid"]))
    if args.json:
        print(json.dumps({"sections": review["sections"]}, indent=2))
    elif review["sections"]:
        print("\n\n".join(_describe(s) for s in review["sections"]))
    else:
        print(f'{it["id"]}: no proposed sections')


def ask(root: Path, args) -> None:
    remote, project, it = _on_server(root, args.query)
    asked = _ask(lambda: remote.review_question(project, it["uid"], args.section, args.note, " ".join(args.text), _who_runs()))
    print(f'{it["id"]}: asked about note {asked["note"]} on {args.section}')


def withdraw(root: Path, args) -> None:
    remote, project, it = _on_server(root, args.query)
    done = _ask(lambda: remote.review_withdraw(project, it["uid"], args.section, _who_runs()))
    now = f'it is {done["status"]} again' if done["status"] else "nothing is proposed for it now"
    print(f'{it["id"]}: withdrew revision {done["withdrew"]} of {args.section}; {now}')


def refuse_move_of_reviewed(root: Path, it: dict) -> None:
    if not it["uid"] or not sync.enabled(root):
        return
    if sync.offline():
        die(f'{it["id"]} can\'t be moved offline: the server knows whether it has reviews.', 1)
    try:
        has_reviews = remote_for(root).review(sync.sync_config(root)["project"], it["uid"])["everProposed"]
    except RemoteError as e:
        if e.status == 404:
            return
        die(f'{it["id"]} not moved: the server couldn\'t say whether it has reviews ({e}).', 1)
    if has_reviews:
        die(f'{it["id"]} has reviews, which stay with its project, so it can\'t be moved.', 1)


def _on_server(root: Path, query: str):
    it = store.resolve_item(root, query)
    remote = remote_for(root)
    if remote is None or sync.offline():
        die("todo review needs the store synced to a team server.", 1)
    if not it["uid"]:
        die(f'{it["id"]} isn\'t on the server yet: run `todo sync` first.', 1)
    return remote, sync.sync_config(root)["project"], it


def _ask(call) -> dict:
    try:
        return call()
    except RemoteError as e:
        die(f"todo review failed: {e}", 1)


def _who_runs() -> dict:
    env = {"role": os.environ.get("AGENT_TOOLS_ROLE"), "session": os.environ.get("CLAUDE_CODE_SESSION_ID")}
    return {k: v for k, v in env.items() if v}


def _sections_from(file: str, item_id: str) -> list:
    try:
        proposal = json.loads(sys.stdin.read() if file == "-" else Path(file).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        die(f"Can't read the sections from {file}: {e}", 2)
    if isinstance(proposal, list):
        return proposal
    sections = proposal.get("sections") if isinstance(proposal, dict) else None
    if not isinstance(sections, list):
        die('The file holds {"sections": [...]}, or the list alone.', 2)
    if proposal.get("proposal", item_id) != item_id:
        die(f'The file is for proposal {proposal["proposal"]}, not {item_id}.', 2)
    return sections


def _describe(s: dict) -> str:
    replaces = f', replaces {s["replaces"]}' if s.get("replaces") else ""
    lines = [s["section"], f'  {s["status"]}, revision {s["revision"]}, {s["file"]}{replaces}']
    judged = s["lastJudged"]
    if judged and judged["revision"] != s["revision"]:
        lines.append(_block(f'{judged["verdict"]} text (revision {judged["revision"]})', judged["text"]))
    lines.append(_block("proposed text", s["text"]))
    for note in s["notes"]:
        lines.append(f'  note {note["note"]} on revision {note["revision"]}: {note["text"]}')
        lines += [f'    question: {q["question"]}' for q in note["questions"]]
    return "\n".join(lines)


def _block(label: str, text: str | None) -> str:
    body = "(removed)" if text is None else text
    return f"  {label}:\n" + "\n".join(f"    {line}" for line in body.split("\n"))
