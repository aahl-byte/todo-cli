"""todo move — carry an item, whole, from one store into another.

The item keeps its folder, id and uids. The target's server has never seen
it, so the copy is readied for a first push there: its server-confirmed
history becomes provisional again, to be sent with the item's create, and
its docs' bases are rebuilt from the target server so every doc uploads.
"""

import shutil
from pathlib import Path

from . import docs, frontmatter, store, yamlio
from .util import die


def move_item(src_root: Path, query: str, dst_root: Path) -> Path:
    """Move the item `query` names out of `src_root` into the same folder of
    `dst_root`; returns its new directory."""
    if src_root.resolve() == dst_root.resolve():
        die("The item is already in that store.", 2)
    if not dst_root.is_dir():
        die(f"No {store.ROOT_NAME} found at {dst_root}", 2)
    it = store.resolve_item(src_root, query)
    src = store._find_dir(src_root, it["id"])
    _refuse_clash(dst_root, src.name, it.get("uid"))
    dst = dst_root / src.parent.name / src.name
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(src, dst)
    _unconfirm_history(dst)
    _rebuild_doc_bases(dst)
    shutil.rmtree(src)
    return dst


def _refuse_clash(dst_root: Path, item_id: str, uid: str | None) -> None:
    for d in store._item_dirs(dst_root):
        if d.name == item_id:
            die(f"{dst_root} already has an item {item_id} (in {d.parent.name}).", 1)
        if uid and _uid(d) == uid:
            die(f"{dst_root} already holds this item, as {d.name}.", 1)


def _uid(d: Path) -> str | None:
    try:
        meta = yamlio.read(d / store.ITEM_FILE)
    except Exception:  # noqa: BLE001 — an unreadable item can't be this one
        return None
    return str(meta.get("uid")) if isinstance(meta, dict) and meta.get("uid") else None


def _unconfirm_history(item_dir: Path) -> None:
    for e in store.read_entries(item_dir / store.HISTORY_DIR):
        if e["meta"].pop("server", None) is not None:
            yamlio.write_atomic(e["file"], frontmatter.dump_map(e["meta"]))


def _rebuild_doc_bases(item_dir: Path) -> None:
    d = item_dir / docs.DOCS_DIR
    if d.is_dir():
        (d / docs.REBUILD_FILE).touch()
