# -*- coding: utf-8 -*-
"""成品库：成品的元信息（溯源）、列表、改名、删除、Cocos/Unity 导出包。

设计目标：任何一个成品都必须能回答三个问题
  1. 它是从哪个原始骨架文件（.skel / .json）来的
  2. 换掉了哪些块、用的什么引擎和风格
  3. 能不能直接拖进 Cocos / Unity 用
"""
from __future__ import annotations

import json
import os
import re
import shutil
import time
import zipfile
from pathlib import Path
from typing import List, Optional

SCHEMA = 2
_BAD = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


# ---------------------------------------------------------------- 基础

def safe_name(name: str, fallback: str = "reskin") -> str:
    """把成品名变成安全的文件名。"""
    s = _BAD.sub("_", (name or "").strip())
    s = s.strip(". ")
    s = re.sub(r"\s+", " ", s)
    return (s or fallback)[:80]


def _read_varint(data: bytes, i: int):
    b = data[i]
    i += 1
    result = b & 0x7F
    shift = 7
    while b & 0x80:
        b = data[i]
        i += 1
        result |= (b & 0x7F) << shift
        shift += 7
        if shift > 35:
            break
    return result, i


def skel_version(path: Optional[str]) -> Optional[str]:
    """从二进制 .skel 头部读出 Spine 版本（如 3.8.99）。

    二进制头是 [hash 串][版本串]，每个串前有一个长度字节。不同小版本对
    长度字节的处理略有差异，所以这里不依赖精确的游标推进，而是直接扫描
    形如 x.y.z 的串，并用"前一个字节等于串长"做二次校验。
    """
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, "rb") as f:
            data = f.read(256)
        for m in re.finditer(rb"(\d{1,2})\.(\d{1,2})\.(\d{1,3})", data):
            txt = m.group(0).decode("ascii")
            start = m.start()
            if start > 0 and data[start - 1] == len(txt):
                return txt
        m = re.search(rb"(\d{1,2})\.(\d{1,2})\.(\d{1,3})", data)
        if m:
            return m.group(0).decode("ascii")
    except Exception:
        pass
    return None


def json_version(path: Optional[str]) -> Optional[str]:
    """从 .json 骨架里读 spine 版本字段。"""
    if not path or not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            head = f.read(4000)
        m = re.search(r'"spine"\s*:\s*"([\d.]+)"', head)
        if m:
            return m.group(1)
    except Exception:
        pass
    return None


def default_display_name(asset_name: str, skin_label: str = "", when: Optional[float] = None) -> str:
    stamp = time.strftime("%m%d_%H%M", time.localtime(when or time.time()))
    parts = [asset_name]
    if skin_label:
        parts.append(skin_label)
    parts.append(stamp)
    return "_".join(p for p in parts if p)


# ---------------------------------------------------------------- meta

def meta_path(out_dir: str, jid: str) -> Path:
    return Path(out_dir) / jid / "meta.json"


def _upgrade(meta: dict) -> dict:
    """把旧版 meta 补齐成 v2 结构，保证界面拿到的字段一致。"""
    if meta.get("schema") == SCHEMA:
        return meta

    src = meta.get("source")
    if not isinstance(src, dict):
        src = {
            "key": meta.get("key", ""),
            "name": meta.get("name", ""),
            "group": (meta.get("key", "").split("/")[0] if meta.get("key") else ""),
            "atlas_path": meta.get("atlas_path", ""),
            "atlas": os.path.basename(meta.get("atlas_path", "") or ""),
            "skel_path": None,
            "skel": None,
            "json_path": None,
            "json": None,
            "png": [],
            "png_paths": [],
            "spine_version": None,
            "canvas": None,
        }
        meta["source"] = src

    work = meta.get("work")
    if not isinstance(work, dict):
        meta["work"] = {
            "engine": meta.get("engine", ""),
            "preset": meta.get("preset", ""),
            "style": meta.get("style", ""),
            "processed": meta.get("total", 0),
            "total_regions": None,
            "seconds": None,
            "finished_at": meta.get("finished"),
            "started_at": None,
            "region_names": [],
        }
    work = meta["work"]

    # 旧版只存了 atlas 路径，从这里反推骨骼、贴图、尺寸、版本
    ap = src.get("atlas_path") or ""
    if ap and os.path.exists(ap):
        base = os.path.splitext(ap)[0]
        if not src.get("skel_path") and not src.get("json_path"):
            for ext in (".skel", ".json"):
                p = base + ext
                if os.path.exists(p):
                    if ext == ".skel":
                        src["skel_path"] = p
                        src["skel"] = os.path.basename(p)
                    else:
                        src["json_path"] = p
                        src["json"] = os.path.basename(p)
        if not src.get("png_paths"):
            try:
                from .atlas_io import load_atlas
                at = load_atlas(ap)
                pgs = []
                for pg in at.pages:
                    cand = os.path.join(os.path.dirname(ap), pg.texture)
                    if os.path.exists(cand):
                        pgs.append(cand)
                if pgs:
                    src["png_paths"] = pgs
                    src["png"] = [os.path.basename(p) for p in pgs]
                if at.pages and not src.get("canvas"):
                    src["canvas"] = [at.pages[0].width, at.pages[0].height]
                if at.region_count and not work.get("total_regions"):
                    work["total_regions"] = at.region_count
            except Exception:
                pass
        if not src.get("spine_version"):
            src["spine_version"] = skel_version(src.get("skel_path")) or json_version(src.get("json_path"))

    meta["schema"] = SCHEMA
    meta.setdefault("display_name", default_display_name(
        meta.get("name", "reskin"), "", meta.get("finished")))
    meta.setdefault("note", "")
    meta.setdefault("status", "done")
    return meta


def load_meta(out_dir: str, jid: str) -> Optional[dict]:
    p = meta_path(out_dir, jid)
    if not p.exists():
        return None
    try:
        return _upgrade(json.loads(p.read_text(encoding="utf-8")))
    except Exception:
        return None


def save_meta(out_dir: str, jid: str, meta: dict) -> None:
    p = meta_path(out_dir, jid)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")


def list_all(out_dir: str) -> List[dict]:
    items: List[dict] = []
    root = Path(out_dir)
    if not root.exists():
        return items
    for d in sorted(root.iterdir()):
        if not d.is_dir():
            continue
        p = d / "meta.json"
        if p.exists():
            try:
                meta = _upgrade(json.loads(p.read_text(encoding="utf-8")))
            except Exception:
                continue
        else:
            # 兜底：老任务/异常中断的任务没有 meta.json，
            # 只要目录里有 atlas+贴图，就当成成品并反推来源，避免成品"消失"
            atl = next(iter(sorted(d.glob("*.atlas"))), None)
            tex = next(iter(sorted(d.glob("*.png"))), None)
            if atl is None or tex is None:
                continue
            mtime = p.stat().st_mtime if p.exists() else atl.stat().st_mtime
            name = os.path.splitext(atl.name)[0]
            meta = _upgrade({
                "id": d.name,
                "key": "",
                "name": name,
                "atlas_path": str(atl),
                "total": 0,
                "finished": mtime,
                "engine": "",
                "preset": "",
                "style": "",
            })
            meta["status"] = "done"
            meta["_legacy"] = True
        meta["_dir"] = str(d)
        meta["_mtime"] = p.stat().st_mtime if p.exists() else atl.stat().st_mtime
        items.append(meta)
    items.sort(key=lambda m: m.get("_mtime", 0), reverse=True)
    return items


def rename(out_dir: str, jid: str, display_name: str, note: Optional[str] = None) -> dict:
    meta = load_meta(out_dir, jid)
    if meta is None:
        raise FileNotFoundError("成品不存在")
    meta["display_name"] = safe_name(display_name, fallback=jid)
    if note is not None:
        meta["note"] = note
    save_meta(out_dir, jid, meta)
    return meta


def delete(out_dir: str, jid: str) -> None:
    d = Path(out_dir) / jid
    if not d.exists():
        raise FileNotFoundError("成品不存在")
    if d.parent.resolve() != Path(out_dir).resolve():
        raise ValueError("路径不合法")
    shutil.rmtree(d)


# ---------------------------------------------------------------- 缩略图

def ensure_thumb(out_dir: str, jid: str, size: int = 360) -> Optional[str]:
    """成品缩略图，优先用左右对比图（能直接看出换了什么）。"""
    d = Path(out_dir) / jid
    target = d / "thumb.png"
    if target.exists():
        return str(target)
    from PIL import Image
    for cand in ("compare.png", "texture.png"):
        src = d / cand
        if not src.exists():
            continue
        try:
            img = Image.open(src).convert("RGBA")
            img.thumbnail((size, size), Image.LANCZOS)
            img.save(target)
            return str(target)
        except Exception:
            continue
    return None


# ---------------------------------------------------------------- 导出

def _atlas_with_texture(atlas_text: str, new_png: str) -> str:
    """把 atlas 里声明的贴图文件名换成新名字（只改页头那一行，其余原样）。"""
    lines = atlas_text.splitlines()
    changed = False
    for i, line in enumerate(lines):
        stripped = line.strip()
        if not stripped or line[:1] in (" ", "\t") or ":" in stripped:
            continue
        if re.search(r"\.(png|jpe?g|webp|bmp)$", stripped, re.I):
            lines[i] = new_png
            changed = True
    if not changed and lines:
        lines.insert(0, new_png)
    return "\n".join(lines) + "\n"


README_TMPL = """【Spine 换皮成品】

成品名　　：{display}
原始资产　：{group} / {asset_name}
来源骨架　：{skel_name}
骨骼版本　：Spine {spine_ver}
图集尺寸　：{canvas_w} × {canvas_h}
重绘规模　：{processed} / {total_regions} 块
换皮引擎　：{engine_label}
风格描述　：{style}
生成时间　：{finished}

—————————————————————————
文件说明
   {file_base}.skel / .json  骨骼与动画（与原文件完全一致，未做任何修改）
   {file_base}.atlas         图集索引（仅把贴图文件名改成 {file_base}.png）
   {file_base}.png           换皮后的图集贴图

—————————————————————————
导入 Cocos Creator
   1. 三个同名文件一起放进 assets 目录
   2. 选中骨骼文件（.skel 或 .json），资源类型设为 spine
   3. 图集选 {file_base}.atlas
   4. 直接使用 skeletonData 里的动画，骨骼与时间轴与原始版本一致

导入 Unity（spine-unity）
   1. 三个文件放进 Assets
   2. 选中骨骼文件，右键 Spine → Import
   3. 会自动生成 SkeletonDataAsset（已关联图集）

注意
   · .atlas 里的坐标没有任何改动，所以图集尺寸必须保持不变
   · 如果缩放了 PNG，图集会错位；如需改尺寸请重新打包
   · 骨骼文件与原文件完全相同，动画名/皮肤名/插槽都沿用原版
"""


def export_zip(out_dir: str, jid: str, dest: str) -> str:
    d = Path(out_dir) / jid
    meta = load_meta(out_dir, jid)
    if meta is None:
        raise FileNotFoundError("成品不存在")

    src = meta.get("source") or {}
    base = safe_name(meta.get("display_name") or jid)

    # 骨骼文件：优先 skel，其次 json
    skel_src = src.get("skel_path")
    ext = ".skel"
    if not skel_src or not os.path.exists(skel_src):
        skel_src = src.get("json_path")
        ext = ".json"
    if not skel_src or not os.path.exists(skel_src):
        raise FileNotFoundError("原始骨骼文件已不存在，无法导出")

    atlas_src = d / "atlas.atlas"
    png_src = d / "texture.png"
    if not atlas_src.exists() or not png_src.exists():
        raise FileNotFoundError("成品文件不完整（缺 atlas 或贴图）")

    atlas_text = atlas_src.read_text(encoding="utf-8", errors="replace")
    atlas_text = _atlas_with_texture(atlas_text, base + ".png")

    canvas = src.get("canvas") or [0, 0]
    work = meta.get("work") or {}
    engine_label = "ComfyUI · Qwen-Image-2.1" if work.get("engine") == "comfy" else "本地材质引擎"
    finished = work.get("finished_at") or meta.get("_mtime") or time.time()
    try:
        finished_txt = time.strftime("%Y-%m-%d %H:%M", time.localtime(float(finished)))
    except Exception:
        finished_txt = "-"

    readme = README_TMPL.format(
        display=meta.get("display_name", base),
        group=src.get("group") or "-",
        asset_name=src.get("name") or "-",
        skel_name=src.get("skel") or src.get("json") or "-",
        spine_ver=src.get("spine_version") or "-",
        canvas_w=canvas[0] if canvas else "-",
        canvas_h=canvas[1] if len(canvas) > 1 else "-",
        processed=work.get("processed", 0),
        total_regions=work.get("total_regions") or "-",
        engine_label=engine_label,
        style=work.get("style") or work.get("preset") or "-",
        finished=finished_txt,
        file_base=base,
    )

    Path(dest).parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(skel_src, f"{base}/{base}{ext}")
        z.writestr(f"{base}/{base}.atlas", atlas_text.encode("utf-8"))
        z.write(png_src, f"{base}/{base}.png")
        z.writestr(f"{base}/导入说明.txt", readme.encode("utf-8-sig"))
    return dest
