import json

import pytest

from todo import cli, remote, review, store
from todo.remote import RemoteError

from .conftest import run_cli
from .fake_server import FakeServer
from .test_sync import make, rnd

SECTION = {"section": "Claims > Deny a claim", "scope": "scenario", "file": "specs/claims.feature", "text": "Then it is denied", "inSpecs": None}


class ReviewServer:
    def __init__(self):
        self.calls = []
        self.results = [{"section": SECTION["section"], "outcome": "waiting"}]
        self.ever_proposed = False
        self.error = None

    def _answer(self, call, answer):
        if self.error:
            raise self.error
        self.calls.append(call)
        return answer

    def review(self, project, item_uid):
        return self._answer(("show", project, item_uid), {"sections": [], "everProposed": self.ever_proposed, "reviewers": []})

    def review_propose(self, project, item_uid, sections, by):
        return self._answer(("propose", project, item_uid, sections, by), {"results": self.results})

    def review_question(self, project, item_uid, section, note, question, by):
        return self._answer(("ask", project, item_uid, section, note, question), {"note": note or 1})

    def review_withdraw(self, project, item_uid, section, by):
        return self._answer(("withdraw", project, item_uid, section), {"withdrew": 2, "status": "changes requested"})


@pytest.fixture
def synced(tmp_path, monkeypatch):
    fake = FakeServer()
    root = make(tmp_path, "a", fake)
    monkeypatch.setenv("TODO_USER", "alice")
    run_cli(root, ["add", "Login bug"])
    assert rnd(root, fake, "alice").error is None
    server = ReviewServer()
    monkeypatch.setattr(review, "remote_for", lambda _root: server)
    return root, server


def _propose(root, tmp_path, body):
    f = tmp_path / "sections.json"
    f.write_text(json.dumps(body))
    run_cli(root, ["review-sections", "propose", "login-bug", str(f)])


def test_propose_sends_the_sections_and_who_ran_it(synced, tmp_path, monkeypatch, capsys):
    root, server = synced
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", "s1")
    monkeypatch.setenv("AGENT_TOOLS_ROLE", "planner")
    _propose(root, tmp_path, {"proposal": "login-bug", "sections": [SECTION]})
    uid = store.resolve_item(root, "login-bug")["uid"]
    assert server.calls == [("propose", "p", uid, [SECTION], {"role": "planner", "session": "s1"})]
    assert "waiting: Claims > Deny a claim" in capsys.readouterr().out


@pytest.mark.parametrize("outcome", ["refused", "denied"])
def test_propose_exits_1_when_a_section_is_refused_or_denied(synced, tmp_path, outcome):
    root, server = synced
    server.results = [{"section": SECTION["section"], "outcome": outcome, "why": "same text"}]
    with pytest.raises(SystemExit) as e:
        _propose(root, tmp_path, [SECTION])
    assert e.value.code == 1


def test_propose_refuses_a_file_for_another_item(synced, tmp_path):
    root, server = synced
    with pytest.raises(SystemExit):
        _propose(root, tmp_path, {"proposal": "other", "sections": [SECTION]})
    assert server.calls == []


def test_ask_and_withdraw_name_the_section(synced, capsys):
    root, server = synced
    run_cli(root, ["review-sections", "ask", "login-bug", SECTION["section"], "which", "status?", "--note", "2"])
    run_cli(root, ["review-sections", "withdraw", "login-bug", SECTION["section"]])
    assert [c[0] for c in server.calls] == ["ask", "withdraw"]
    assert server.calls[0][3:] == (SECTION["section"], 2, "which status?")
    assert "it is changes requested again" in capsys.readouterr().out


def test_move_refuses_an_item_with_reviews_or_one_the_server_cannot_vouch_for(synced, tmp_path):
    root, server = synced
    dst = tmp_path / "b" / ".TODO"
    dst.mkdir(parents=True)
    move = ["move", "login-bug", "--to", str(dst)]
    server.ever_proposed = True
    with pytest.raises(SystemExit):
        run_cli(root, move)
    server.ever_proposed, server.error = False, RemoteError("down")
    with pytest.raises(SystemExit):
        run_cli(root, move)
    assert [d.name for d in store._item_dirs(root)] == ["login-bug"]
    server.error = RemoteError("no such item", 404)
    run_cli(root, move)
    assert [d.name for d in store._item_dirs(dst)] == ["login-bug"]


@pytest.mark.parametrize("argv, command", [
    (["review", "login-bug"], "review"),
    (["review", "show"], "review"),
    (["review", "show", "login-bug"], "review-sections"),
    (["--dir", "review", "--agent", "review", "ask", "x", "s", "q"], "review-sections"),
    (["note", "x", "review", "show", "it"], "note"),
])
def test_review_verbs_leave_the_status_shortcut_alone(argv, command):
    assert cli.build_parser().parse_args(cli._separate_review_verbs(argv)).command == command
