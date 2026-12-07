# -*- coding: utf-8 -*-
"""换装文件库：把工具编辑过的内容存成「换装文件」（类似 PSD），
一个文件下挂多个换装成品（version）。

目录：
  work/library/<docId>/doc.json
  work/library/<docId>/versions/<versionId>/texture.png ...

源资产只读，永远不写回；文件库只收工具真正生成过的成品。
"""
from __future__ import annotations

import json
import os
import shutil
import time
import uuid
from pathlib import Path
from typing import Dict, List, Optional

from . import library

SCHEMA = 1
DOC_FILE = "doc.json"


# ---------------------------------------------------------------- 基础

def _now() -> float:
    return time.time()


def doc_id_for(key: str) -> str:
    return "d" + uuid.uuid5(uuid.NAMESPACE_URL, "spine-doc:" + str(key)).hex[:10]


def _safe_doc_id(doc_id: str) -> bool:
    return bool(doc_id) and all(c.isalnum() or c in "_-" for c in doc_id)


def _read(path: Path) -> Optional[dict]:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


class Store:
    def __init__(self, root: str, legacy_out: str = ""):
        self.root = Path(root)
        self.legacy_out = Path(legacy_out) if legacy_out else None
        self.root.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------ 路径
    def doc_dir(self, doc_id: str) -> Path:
        if not _safe_doc_id(doc_id):
            raise ValueError("非法换装文件号")
        return self.root / doc_id

    def doc_path(self, doc_id: str) -> Path:
        return self.doc_dir(doc_id) / DOC_FILE

    def versions_dir(self, doc_id: str) -> Path:
        return self.doc_dir(doc_id) / "versions"

    def version_dir(self, doc_id: str, vid: str) -> Path:
        if not _safe_doc_id(vid):
            raise ValueError("非法成品号")
        return self.versions_dir(doc_id) / vid

    # ------------------------------------------------ 读写
    def load(self, doc_id: str) -> Optional[dict]:
        p = self.doc_path(doc_id)
        if not p.exists():
            return None
        doc = _read(p)
        if not isinstance(doc, dict):
            return None
        doc.setdefault("versions", [])
        return doc

    def save(self, doc: dict) -> dict:
        doc["schema"] = SCHEMA
        doc["updated"] = _now()
        _write(self.doc_path(doc["id"]), doc)
        return doc

    def all(self) -> List[dict]:
        out: List[dict] = []
        if not self.root.exists():
            return out
        for d in sorted(self.root.iterdir()):
            if not d.is_dir():
                continue
            doc = self.load(d.name)
            if doc is not None:
                out.append(doc)
        out.sort(key=lambda x: float(x.get("updated") or 0), reverse=True)
        return out

    def find_by_key(self, key: str) -> Optional[dict]:
        if not key:
            return None
        for doc in self.all():
            if (doc.get("source") or {}).get("key") == key:
                return doc
        return None

    # ------------------------------------------------ 创建
    def create(self, source: dict, name: str = "") -> dict:
        key = str(source.get("key") or "")
        doc_id = doc_id_for(key or source.get("atlas_path") or uuid.uuid4().hex)
        existing = self.load(doc_id)
        if existing is not None:
            return existing
        asset_name = str(source.get("name") or "换装")
        doc = {
            "schema": SCHEMA,
            "id": doc_id,
            "name": (name or asset_name).strip()[:80],
            "note": "",
            "created": _now(),
            "updated": _now(),
            "source": dict(source),
            "defaults": {"style": "", "preset": ""},
            "draft_prompts": {},
            "versions": [],
        }
        self.doc_dir(doc_id).mkdir(parents=True, exist_ok=True)
        self.versions_dir(doc_id).mkdir(parents=True, exist_ok=True)
        self.save(doc)
        return doc

    def rebind_source(self, doc: dict, asset) -> dict:
        """源资产被移动/更新后，用当前扫描到的路径刷新 doc.source。"""
        src = dict(doc.get("source") or {})
        public = asset.public() if hasattr(asset, "public") else dict(asset or {})
        for k in ("key", "group", "name", "atlas_path", "skel_path", "json_path",
                  "png_paths", "spine_version", "canvas"):
            if k in public and public[k] not in (None, "", [], ()):
                src[k] = public[k]
        if not src.get("atlas"):
            src["atlas"] = os.path.basename(src.get("atlas_path") or "")
        if not src.get("skel"):
            src["skel"] = os.path.basename(src.get("skel_path") or "") or None
        if not src.get("png"):
            src["png"] = [os.path.basename(p) for p in (src.get("png_paths") or [])]
        doc["source"] = src
        return doc

    # ------------------------------------------------ 成品
    def new_version_id(self) -> str:
        return time.strftime("%m%d_%H%M%S") + "_" + uuid.uuid4().hex[:6]

    def version_meta(self, doc_id: str, vid: str) -> Optional[dict]:
        return library.load_meta(str(self.versions_dir(doc_id)), vid)

    def version_public(self, doc_id: str, ver: dict, stamp: bool = True) -> dict:
        vid = ver.get("id")
        base = {
            "id": vid,
            "name": ver.get("name") or vid,
            "note": ver.get("note") or "",
            "created": ver.get("created") or 0,
            "engine": ver.get("engine") or "",
            "preset": ver.get("preset") or "",
            "style": ver.get("style") or "",
            "processed": ver.get("processed") or 0,
            "totalRegions": ver.get("totalRegions") or 0,
            "seconds": ver.get("seconds"),
            "status": ver.get("status") or "done",
            "urls": {
                "thumb": f"/media/libthumb?id={vid}",
                "cover": f"/media/doccover?id={doc_id}&v={vid}",
                "compare": f"/media/out?doc={doc_id}&v={vid}&f=compare.png",
                "preview": f"/media/out?doc={doc_id}&v={vid}&f=preview.png",
                "texture": f"/media/out?doc={doc_id}&v={vid}&f=texture.png",
                "atlas": f"/media/out?doc={doc_id}&v={vid}&f=atlas.atlas",
                "zip": f"/api/doc/export?doc={doc_id}&v={vid}",
                "anim": f"compare.html?doc={doc_id}&v={vid}",
            },
        }
        if stamp:
            t = ver.get("created") or ver.get("finished") or 0
            base["stamp"] = str(t)
        return base

    def public(self, doc: dict) -> dict:
        src = doc.get("source") or {}
        versions = [self.version_public(doc["id"], v) for v in (doc.get("versions") or [])]
        versions.sort(key=lambda v: str(v.get("id") or ""), reverse=True)
        cover = ""
        if versions:
            cover = versions[0]["urls"]["cover"]
        return {
            "id": doc["id"],
            "name": doc.get("name") or src.get("name") or doc["id"],
            "note": doc.get("note") or "",
            "created": doc.get("created") or 0,
            "updated": doc.get("updated") or 0,
            "source": {
                "key": src.get("key"),
                "group": src.get("group"),
                "name": src.get("name"),
                "atlas": src.get("atlas"),
                "skel": src.get("skel"),
                "json": src.get("json"),
                "spineVersion": src.get("spine_version"),
                "canvas": src.get("canvas"),
                "atlasPath": src.get("atlas_path"),
            },
            "versionCount": len(versions),
            "cover": cover,
            "versions": versions,
            "draftPrompts": doc.get("draft_prompts") or {},
            "defaults": doc.get("defaults") or {},
        }

    def upsert_version(self, doc_id: str, vid: str, meta: dict, name: str = "") -> dict:
        doc = self.load(doc_id)
        if doc is None:
            raise FileNotFoundError("换装文件不存在")
        work = meta.get("work") or {}
        src = meta.get("source") or {}
        entry = next((v for v in doc.get("versions") or [] if v.get("id") == vid), None)
        if entry is None:
            entry = {"id": vid, "created": work.get("finished_at") or _now()}
            doc.setdefault("versions", []).append(entry)
        entry.update({
            "name": name or meta.get("display_name") or entry.get("name") or vid,
            "created": work.get("finished_at") or entry.get("created") or _now(),
            "engine": work.get("engine") or "",
            "preset": work.get("preset") or "",
            "style": work.get("style") or "",
            "processed": work.get("processed") or 0,
            "totalRegions": work.get("total_regions") or 0,
            "seconds": work.get("seconds"),
            "status": meta.get("status") or "done",
        })
        for k in ("key", "group", "name", "atlas_path", "atlas", "skel_path", "skel",
                  "json_path", "json", "png", "png_paths", "spine_version", "canvas"):
            if k in src and src[k]:
                doc.setdefault("source", {})[k] = src[k]
        if not doc.get("name"):
            doc["name"] = (src.get("name") or doc_id)
        self.save(doc)
        return doc

    def set_version_name(self, doc_id: str, vid: str, name: str) -> dict:
        doc = self.load(doc_id)
        if doc is None:
            raise FileNotFoundError("换装文件不存在")
        entry = next((v for v in doc.get("versions") or [] if v.get("id") == vid), None)
        if entry is None:
            raise FileNotFoundError("成品不存在")
        entry["name"] = library.safe_name(name, fallback=vid)
        self.save(doc)
        meta = self.version_meta(doc_id, vid)
        if meta:
            meta["display_name"] = entry["name"]
            library.save_meta(str(self.versions_dir(doc_id)), vid, meta)
        return doc

    def remove_version(self, doc_id: str, vid: str) -> dict:
        doc = self.load(doc_id)
        if doc is None:
            raise FileNotFoundError("换装文件不存在")
        d = self.version_dir(doc_id, vid)
        if not d.exists():
            raise FileNotFoundError("成品不存在")
        shutil.rmtree(d)
        doc["versions"] = [v for v in (doc.get("versions") or []) if v.get("id") != vid]
        self.save(doc)
        return doc

    # ------------------------------------------------ 文件级操作
    def rename(self, doc_id: str, name: str, note: Optional[str] = None) -> dict:
        doc = self.load(doc_id)
        if doc is None:
            raise FileNotFoundError("换装文件不存在")
        doc["name"] = library.safe_name(name, fallback=doc_id)
        if note is not None:
            doc["note"] = note
        self.save(doc)
        return doc

    def delete(self, doc_id: str) -> None:
        d = self.doc_dir(doc_id)
        if not d.exists():
            raise FileNotFoundError("换装文件不存在")
        shutil.rmtree(d)

    def export_zip(self, doc_id: str, vid: str, dest: str) -> str:
        return library.export_zip(str(self.versions_dir(doc_id)), vid, dest)

    def ensure_cover(self, doc_id: str, vid: str) -> Optional[str]:
        d = self.version_dir(doc_id, vid)
        if not d.exists():
            return None
        cover = d / "cover.png"
        if cover.exists():
            return str(cover)
        # 优先成品封面
        from PIL import Image
        for cand in ("compare.png", "texture.png"):
            src = d / cand
            if not src.exists():
                continue
            try:
                img = Image.open(src).convert("RGBA")
                img.thumbnail((480, 480), Image.LANCZOS)
                img.save(cover)
                return str(cover)
            except Exception:
                continue
        return None

    def warm_covers(self) -> int:
        """启动时把缺失的成品封面补齐，文件库/成品列表不会出现空白卡片。"""
        made = 0
        for doc in self.all():
            for v in doc.get("versions") or []:
                vid = v.get("id")
                if not vid:
                    continue
                d = self.version_dir(doc["id"], vid)
                if not (d / "cover.png").exists():
                    try:
                        if self.ensure_cover(doc["id"], vid):
                            made += 1
                    except Exception:
                        pass
        return made

    # ------------------------------------------------ 迁移
    def migrate_legacy(self, log=print) -> int:
        """把 work/out/<job>/ 旧成品按源资产归到换装文件下。

        返回迁移的成品数量。已经迁移过的目录自然为空，不会重复。
        """
        if self.legacy_out is None or not self.legacy_out.exists():
            return 0
        moved = 0
        docs: Dict[str, dict] = {}
        for d in sorted(self.legacy_out.iterdir()):
            if not d.is_dir():
                continue
            meta = library.load_meta(str(self.legacy_out), d.name)
            if meta is None:
                continue
            src = meta.get("source") or {}
            key = str(src.get("key") or src.get("atlas_path") or "")
            if not key:
                key = "legacy:" + d.name
            doc = docs.get(key)
            if doc is None:
                doc = self.find_by_key(key)
                if doc is None:
                    doc = self.create({
                        "key": key,
                        "group": src.get("group") or "",
                        "name": src.get("name") or d.name,
                        "atlas_path": src.get("atlas_path") or "",
                        "atlas": src.get("atlas") or "",
                        "skel_path": src.get("skel_path"),
                        "skel": src.get("skel"),
                        "json_path": src.get("json_path"),
                        "json": src.get("json"),
                        "png_paths": src.get("png_paths") or [],
                        "png": src.get("png") or [],
                        "spine_version": src.get("spine_version"),
                        "canvas": src.get("canvas") or (0, 0),
                    })
                docs[key] = doc
            vid = d.name
            target = self.version_dir(doc["id"], vid)
            try:
                if target.exists():
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(d), str(target))
            except Exception as e:
                log(f"[library] 迁移 {vid} 失败：{e}")
                continue
            self.upsert_version(doc["id"], vid, meta, name=meta.get("display_name") or vid)
            moved += 1
        # 清掉空目录
        try:
            for d in list(self.legacy_out.iterdir()):
                if d.is_dir() and not any(d.iterdir()):
                    d.rmdir()
        except Exception:
            pass
        if moved:
            log(f"[library] 已把 {moved} 个旧成品迁入文件库 {self.root}")
        return moved
