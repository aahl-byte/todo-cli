"""Moving an item between two synced stores, each on its own server project."""

import pytest

from todo import review, store

from .conftest import run_cli
from .fake_server import FakeServer
from .test_sync import make, rnd


@pytest.fixture
def moved(tmp_path, monkeypatch):
    """An item with every kind of child, pushed to `old`, then moved to a store on `new`."""
    old, new = FakeServer("old"), FakeServer("new")
    src, dst = make(tmp_path, "src", old), make(tmp_path, "dst", new)
    monkeypatch.setenv("TODO_USER", "alice")
    monkeypatch.setattr(review, "remote_for", lambda _root: old.client("alice"))
    run_cli(src, ["add", "Login bug"])
    run_cli(src, ["task", "add", "login-bug", "repro", "--phase", "1"])
    run_cli(src, ["note", "login-bug", "why it breaks"])
    run_cli(src, ["log", "login-bug", "tried x"])
    run_cli(src, ["check", "add", "login-bug", "db-script", "migrate"])
    doc = tmp_path / "design.md"
    doc.write_text("# design\n")
    run_cli(src, ["doc", "add", "login-bug", str(doc)])
    assert rnd(src, old, "alice").error is None
    run_cli(src, ["start", "login-bug"])
    assert rnd(src, old, "alice").error is None
    run_cli(src, ["move", "login-bug", "--to", str(dst)])
    assert rnd(dst, new, "alice").error is None
    return src, dst, old, new


def _uids(server, entity):
    return {u for u, r in server.rows.items() if r["_entity"] == entity}


def test_every_entity_arrives_on_the_new_project_with_its_uid(moved):
    _, _, old, new = moved
    assert _uids(old, "history")
    for entity in ("item", "task", "note", "log", "check", "history"):
        assert _uids(new, entity) == _uids(old, entity), entity


def test_docs_upload_to_the_new_project(moved):
    _, _, _, new = moved
    assert [b for b in new.blobs.values()] == [b"# design\n"]


def test_the_item_leaves_the_source_store(moved):
    src, dst, old, _ = moved
    assert store._item_dirs(src) == []
    assert [d.name for d in store._item_dirs(dst)] == ["login-bug"]
    assert rnd(src, old, "alice").error is None
    assert store._item_dirs(src) == []


def test_an_item_id_the_target_already_has_is_refused(tmp_path, monkeypatch):
    src, dst = tmp_path / "a" / ".TODO", tmp_path / "b" / ".TODO"
    for root in (src, dst):
        root.mkdir(parents=True)
        run_cli(root, ["add", "Login bug"])
    with pytest.raises(SystemExit):
        run_cli(src, ["move", "login-bug", "--to", str(dst)])
    assert [d.name for d in store._item_dirs(src)] == ["login-bug"]
