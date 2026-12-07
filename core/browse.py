# -*- coding: utf-8 -*-
"""浏览版面后端：多文件夹挂载、递归扫描 Spine 资产、搜索、文件服务。

源资产只读；这里不会写入用户的 spine 目录。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
from pathlib import Path
from typing import Dict, List, Optional

from . import library
from .atlas_io import load_atlas

SKIP_DIRS = {"node_modules", "__pycache__", ".git", ".svn", "work", "library", "cache",
             "$RECYCLE.BIN", "System Volume Information"}
IMG_EXT = {".png", ".webp", ".jpg", ".jpeg"}
_SCAN_TTL = 4.0
_scan_cache: Dict[str, tuple] = {}


def _skip(name: str) -> bool:
    return name.startswith(".") or name in SKIP_DIRS


def guess_cat(text: str) -> str:
    s = (text or "").lower()
    if re.search(r"特效|effect|fx|vfx|particle|skill_?fx", s):
        return "特效"
    if re.search(r"物品|道具|item|prop|collect|pickup", s):
        return "物品"
    if re.search(r"角色|人物|character|char|hero|npc|avatar|怪物|敌人|monster|mob|enemy|boss", s):
        return "角色"
    return ""


def _name_of(atlas_path: Path) -> str:
    name = atlas_path.parent.name
    if name.lower() in ("prefabs", "assets", "spine", "export", "output", "data"):
        name = atlas_path.parent.parent.name
    return name


def asset_from_atlas(atlas_path: str, mount: dict) -> Optional[dict]:
    p = Path(atlas_path)
    if not p.exists():
        return None
    base = p.with_suffix("")
    skel = base.with_suffix(".skel")
    js = base.with_suffix(".json")
    if not skel.exists() and not js.exists():
        return None
    skel_path = str(skel) if skel.exists() else str(js)
    pages: List[str] = []
    png_paths: List[str] = []
    canvas = (0, 0)
    try:
        at = load_atlas(str(p))
        for pg in at.pages:
            pages.append(pg.texture)
            cand = p.parent / pg.texture
            if cand.exists():
                png_paths.append(str(cand))
        if at.pages:
            canvas = (at.pages[0].width, at.pages[0].height)
    except Exception:
        pass
    if not png_paths:
        for ext in (".png", ".webp", ".jpg"):
            cand = base.with_suffix(ext)
            if cand.exists():
                png_paths.append(str(cand))
                pages.append(cand.name)
                break
    if not png_paths:
        return None

    root = Path(mount["path"])
    try:
        rel = p.parent.relative_to(root).as_posix()
    except Exception:
        rel = p.parent.name
    key = rel if mount.get("main") else f"{mount['id']}/{rel}"
    # 同一个文件夹里可能有多套 atlas（如角色本体 + 升级版），
    # 用图集名做后缀区分，避免资产互相覆盖。
    stem = p.stem
    if os.path.normcase(stem) != os.path.normcase(_name_of(p)):
        key = key + "#" + stem
    version = library.skel_version(str(skel) if skel.exists() else None) or \
        library.json_version(str(js) if js.exists() else None)
    try:
        size = os.path.getsize(skel_path)
    except OSError:
        size = 0
    return {
        "type": "spine",
        "id": str(p.resolve()),
        "path": str(p.resolve()),
        "atlas": str(p.resolve()),
        "skel": str(Path(skel_path).resolve()),
        "binary": skel.exists(),
        "name": _name_of(p),
        "dir": str(p.parent),
        "pages": pages,
        "pngPaths": png_paths,
        "version": version or "",
        "size": size,
        "thumbKey": hashlib.md5(str(p.resolve()).encode("utf-8")).hexdigest()[:16],
        "cat": guess_cat(str(p.parent)),
        "key": key,
        "mountId": mount["id"],
        "mountName": mount.get("name") or "",
        "canvas": list(canvas),
    }


def scan_mount(mount: dict) -> List[dict]:
    root = Path(mount.get("path") or "")
    if not root.exists() or not root.is_dir():
        return []
    stamp = f"{root}|{os.path.getmtime(root) if root.exists() else 0}"
    hit = _scan_cache.get(stamp)
    if hit and time.time() - hit[0] < _SCAN_TTL:
        return hit[1]
    out: List[dict] = []
    seen = set()
    for dirpath, dirnames, filenames in os.walk(str(root)):
        dirnames[:] = [d for d in dirnames if not _skip(d)]
        for fn in filenames:
            if not fn.lower().endswith(".atlas"):
                continue
            ap = os.path.join(dirpath, fn)
            if ap in seen:
                continue
            seen.add(ap)
            asset = asset_from_atlas(ap, mount)
            if asset:
                out.append(asset)
    out.sort(key=lambda a: a["id"])
    _scan_cache[stamp] = (time.time(), out)
    return out


def scan_all(mounts: List[dict]) -> List[dict]:
    out: List[dict] = []
    for m in mounts:
        out.extend(scan_mount(m))
    return out


def normalize_mounts(cfg: dict) -> List[dict]:
    raw = cfg.get("mounts")
    mounts: List[dict] = []
    if isinstance(raw, list):
        for i, m in enumerate(raw):
            if not isinstance(m, dict):
                continue
            p = str(m.get("path") or "").strip()
            if not p:
                continue
            mounts.append({
                "id": str(m.get("id") or f"m{i+1}"),
                "name": str(m.get("name") or os.path.basename(p.rstrip("\\/")) or p),
                "path": p,
                "main": bool(m.get("main")),
            })
    if not mounts:
        root = str(cfg.get("spine_root") or "")
        if root:
            mounts.append({"id": "main", "name": "素材库", "path": root, "main": True})
    # 保证只有一个 main，且默认第一个是 main（key 兼容旧成品）
    main_found = False
    for m in mounts:
        if m.get("main") and not main_found:
            main_found = True
        else:
            m["main"] = False
    if mounts and not main_found:
        mounts[0]["main"] = True
    return mounts


def dirs_of(mounts: List[dict]) -> List[dict]:
    out = []
    for m in mounts:
        p = Path(m["path"])
        out.append({
            "type": "mount",
            "id": m["id"],
            "name": m["name"],
            "path": m["path"],
            "exists": p.exists() and p.is_dir(),
            "count": len(scan_mount(m)) if p.exists() else 0,
        })
    return out


def search(mounts: List[dict], q: str) -> List[dict]:
    needle = (q or "").lower()
    if not needle:
        return []
    out = []
    for a in scan_all(mounts):
        if needle in a["name"].lower() or needle in a["id"].lower() or needle in a.get("dir", "").lower():
            out.append(a)
    return out[:400]


def pick_dir(path: str) -> dict:
    """系统文件夹选择器用：列出磁盘或某个目录下的子文件夹。"""
    if not path:
        drives = []
        if os.name == "nt":
            import string
            for letter in string.ascii_uppercase:
                d = f"{letter}:\\"
                if os.path.exists(d):
                    drives.append({"name": d, "path": d, "type": "drive"})
        else:
            drives.append({"name": "/", "path": "/", "type": "drive"})
        return {"path": "", "name": "选择磁盘", "dirs": drives, "parent": None}
    p = Path(path)
    if not p.exists() or not p.is_dir():
        raise FileNotFoundError("目录不存在")
    dirs = []
    try:
        for e in sorted(os.scandir(str(p)), key=lambda x: x.name.lower()):
            if not e.is_dir() or e.name.startswith(".") or e.name in SKIP_DIRS:
                continue
            dirs.append({"name": e.name, "path": e.path, "type": "dir"})
    except PermissionError:
        pass
    parent = str(p.parent)
    if parent == str(p):
        parent = ""
    return {"path": str(p), "name": p.name or str(p), "dirs": dirs, "parent": parent}


def allowed_file(path: str, mounts: List[dict], extra_roots: List[str] = ()) -> bool:
    p = Path(path).resolve()
    for root in [m["path"] for m in mounts] + list(extra_roots):
        try:
            r = Path(root).resolve()
            if str(p).lower().startswith(str(r).lower() + os.sep.lower()) or p == r:
                return True
        except Exception:
            continue
    return False


THUMB_DIR = Path(__file__).resolve().parent.parent / "work" / "cache" / "thumbs"


def thumb_path(thumb_id: str) -> Optional[Path]:
    if not thumb_id or not re.fullmatch(r"[0-9a-fA-F]{8,64}", thumb_id):
        return None
    return THUMB_DIR / (thumb_id + ".png")


def save_thumb(thumb_id: str, data_url: str) -> bool:
    import base64
    m = re.match(r"^data:image/png;base64,(.+)$", data_url or "", re.S)
    if not m:
        return False
    p = thumb_path(thumb_id)
    if p is None:
        return False
    THUMB_DIR.mkdir(parents=True, exist_ok=True)
    p.write_bytes(base64.b64decode(m.group(1)))
    return True
