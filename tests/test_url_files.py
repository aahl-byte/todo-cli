"""`todo url` on a file this machine holds stores the file as a doc instead of a link."""

import urllib.parse

import pytest

from todo import docs, store

from .conftest import run_cli


def doc_names(root, q="beta"):
    it = store.resolve_item(root, q)
    d = root / it["folder"] / it["id"] / docs.DOCS_DIR
    return sorted(p.name for p in d.iterdir() if not p.name.startswith(".")) if d.is_dir() else []


def links(root, q="beta"):
    return [n for n in store.resolve_item(root, q).get("notes") or [] if n.get("kind") == "link"]


def viewer_url(path):
    return "https://host.example/watchtower/latest/file?path=" + urllib.parse.quote(str(path), safe="")


@pytest.mark.parametrize("as_url", [str, lambda p: p.as_uri(), viewer_url],
                         ids=["bare path", "file url", "file viewer url"])
def test_a_local_file_becomes_a_doc(root, tmp_path, capsys, as_url):
    src = tmp_path / "plan.md"
    src.write_text("# Plan\n")
    run_cli(root, ["url", "beta", as_url(src), "--type", "documentation"])
    assert doc_names(root) == ["plan.md"] and links(root) == []
    assert "beta: doc plan.md added" in capsys.readouterr().out


def test_a_web_url_stays_a_link(root):
    run_cli(root, ["url", "beta", "https://example.com/spec", "--type", "documentation"])
    assert [(n.get("meta") or {}).get("url") for n in links(root)] == ["https://example.com/spec"] and doc_names(root) == []


def test_a_file_url_to_a_missing_file_is_refused(root, tmp_path, capsys):
    with pytest.raises(SystemExit) as e:
        run_cli(root, ["url", "beta", (tmp_path / "gone.md").as_uri()])
    assert e.value.code == 2 and "todo doc add" in capsys.readouterr().err
    assert links(root) == []
