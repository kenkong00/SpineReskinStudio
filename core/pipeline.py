# -*- coding: utf-8 -*-
"""资产扫描、region 列表、换皮任务编排。"""
from __future__ import annotations

import json
import os
import shutil
import time
import traceback
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional

from PIL import Image

from . import imaging
from .atlas_io import Atlas, Region, load_atlas
from .engine_mock import apply_preset
from .prompt import build_negative, build_part_prompt, guess_part, part_group, skin_prefix

THUMB = 96
GRID_COLS = 18

_COLOR_LOCK_WORDS = (
    "颜色不变", "色彩不变", "颜色保持一致", "色彩保持一致",
    "保持原色", "保持原来的颜色", "颜色保持", "色彩保持",
    "不改变颜色", "不要改变颜色", "不要变色", "颜色不要变", "色彩不要变",
)


def _has_alpha(img: Image.Image) -> bool:
    lo, _hi = img.getchannel("A").getextrema()
    return lo < 250


def wants_color_lock(text: str) -> bool:
    text = text or ""
    return any(w in text for w in _COLOR_LOCK_WORDS)


# ---------------------------------------------------------------- 资产

@dataclass
class Asset:
    key: str
    name: str
    directory: str
    atlas_path: str
    png_paths: List[str] = field(default_factory=list)
    skel_path: Optional[str] = None
    json_path: Optional[str] = None
    group: str = ""
    spine_version: Optional[str] = None
    canvas: tuple = (0, 0)

    def public(self) -> dict:
        return {
            "key": self.key,
            "name": self.name,
            "group": self.group,
            "directory": self.directory,
            "atlas": os.path.basename(self.atlas_path),
            "png": [os.path.basename(p) for p in self.png_paths],
            "skel": os.path.basename(self.skel_path) if self.skel_path else None,
            "json": os.path.basename(self.json_path) if self.json_path else None,
            "spineVersion": self.spine_version,
            "canvas": list(self.canvas),
        }


def _pick_sibling(base: Path, exts: List[str]) -> Optional[str]:
    for ext in exts:
        p = base.with_suffix(ext)
        if p.exists():
            return str(p)
    return None


def scan_assets(root: str) -> List[Asset]:
    root_path = Path(root)
    found: List[Asset] = []
    if not root_path.exists():
        return found

    for atlas_path in sorted(root_path.rglob("*.atlas")):
        base = atlas_path.with_suffix("")
        pngs: List[str] = []
        canvas = (0, 0)
        # 优先用 atlas 里声明的贴图名
        try:
            atlas = load_atlas(str(atlas_path))
            for page in atlas.pages:
                candidate = atlas_path.parent / page.texture
                if candidate.exists():
                    pngs.append(str(candidate))
            if atlas.pages:
                canvas = (atlas.pages[0].width, atlas.pages[0].height)
        except Exception:
            pass
        if not pngs:
            for ext in (".png", ".webp", ".jpg"):
                p = base.with_suffix(ext)
                if p.exists():
                    pngs.append(str(p))
                    break
        if not pngs:
            continue

        rel = atlas_path.parent.relative_to(root_path)
        parts = rel.parts
        group = parts[0] if len(parts) > 1 else ""

        name = atlas_path.parent.name
        if name.lower() in ("prefabs", "assets", "spine", "export", "output"):
            name = atlas_path.parent.parent.name

        found.append(Asset(
            key=str(rel).replace("\\", "/"),
            name=name,
            directory=str(atlas_path.parent),
            atlas_path=str(atlas_path),
            png_paths=pngs,
            skel_path=_pick_sibling(base, [".skel"]),
            json_path=_pick_sibling(base, [".json"]),
            group=group,
            spine_version=None,
            canvas=canvas,
        ))

    # 补骨骼版本（读文件头，很便宜）
    from .library import json_version, skel_version
    for a in found:
        a.spine_version = skel_version(a.skel_path) or json_version(a.json_path)
    return found


# ---------------------------------------------------------------- 缩略图

def build_region_payload(asset: Asset, cache_dir: str) -> dict:
    atlas = load_atlas(asset.atlas_path)
    page = atlas.pages[0] if atlas.pages else None
    if page is None:
        raise ValueError("atlas 里没有有效的 page")

    page_img = imaging.load_rgba(asset.png_paths[0])
    regions_meta = []
    thumbs = []

    for idx, region in enumerate(page.regions):
        if region.size == (0, 0):
            continue
        try:
            tile, _ = imaging.crop_region(page_img, region, pad=0)
            thumb = imaging.make_thumb(tile, THUMB)
        except Exception:
            thumb = Image.new("RGBA", (THUMB, THUMB), (60, 0, 0, 255))
        thumbs.append((idx, thumb))
        regions_meta.append({
            "index": idx,
            "regionIndex": idx,
            "name": region.name,
            "part": guess_part(region.name),
            "group": part_group(region.name),
            "skin": skin_prefix(region.name),
            "w": region.size[0],
            "h": region.size[1],
            "ow": region.orig[0],
            "oh": region.orig[1],
            "x": region.xy[0],
            "y": region.xy[1],
            "rotate": region.degrees,
            "cell": len(regions_meta),
        })

    # 拼成一张总览图，前端用 background-position 显示
    if thumbs:
        rows = (len(thumbs) + GRID_COLS - 1) // GRID_COLS
        cell = THUMB
        sheet = Image.new("RGBA", (GRID_COLS * cell, rows * cell), (18, 20, 25, 255))
        for pos, (_idx, thumb) in enumerate(thumbs):
            r, c = divmod(pos, GRID_COLS)
            sheet.alpha_composite(thumb, (c * cell, r * cell))
    else:
        sheet = Image.new("RGBA", (THUMB, THUMB), (18, 20, 25, 255))

    os.makedirs(cache_dir, exist_ok=True)
    sheet_name = "sheet.png"
    sheet.save(os.path.join(cache_dir, sheet_name))

    return {
        "asset": asset.public(),
        "page": {
            "texture": page.texture,
            "width": page.width,
            "height": page.height,
        },
        "imageUrl": f"/media/page?key={asset.key}",
        "sheetUrl": f"/media/sheet?key={asset.key}",
        "grid": {"cols": GRID_COLS, "cell": THUMB},
        "regions": regions_meta,
        "warnings": atlas.warnings,
    }


def build_thumb_sheet(asset: Asset, texture_path: str, out_path: str,
                      side: int = THUMB, cols: int = GRID_COLS) -> str:
    """把整张图集按 region 顺序裁成透明底缩略图，拼成总览图。

    和 build_region_payload 的 regions 顺序、cell 序号完全一致，
    前端用同一套 background-position 就能显示「原图」和「换皮后」两套。
    """
    atlas = load_atlas(asset.atlas_path)
    page = atlas.pages[0] if atlas.pages else None
    if page is None:
        raise ValueError("atlas 里没有有效的 page")

    page_img = imaging.load_rgba(texture_path)
    thumbs = []
    for _idx, region in enumerate(page.regions):
        if region.size == (0, 0):
            continue
        try:
            tile, _ = imaging.crop_region(page_img, region, pad=0)
            thumb = imaging.make_thumb(tile, side, bg=(0, 0, 0, 0), checker=False)
        except Exception:
            thumb = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        thumbs.append(thumb)

    rows = max(1, (len(thumbs) + cols - 1) // cols)
    sheet = Image.new("RGBA", (cols * side, rows * side), (0, 0, 0, 0))
    for pos, thumb in enumerate(thumbs):
        r, c = divmod(pos, cols)
        sheet.alpha_composite(thumb, (c * side, r * side))

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    tmp = out_path + ".tmp.png"
    sheet.save(tmp)
    os.replace(tmp, out_path)
    return out_path


def build_asset_thumb(asset: Asset, out_path: str, side: int = 240) -> str:
    """资产库封面：取面积最大的 region 裁出来，透明底。"""
    atlas = load_atlas(asset.atlas_path)
    page = atlas.pages[0] if atlas.pages else None
    if page is None:
        raise ValueError("atlas 里没有有效的 page")
    page_img = imaging.load_rgba(asset.png_paths[0])

    best = None
    best_area = 0
    best_pref = None
    best_pref_area = 0
    prefer = {"躯干", "身体", "衣物", "头部", "护甲", "披风", "头发"}
    for region in page.regions:
        area = region.size[0] * region.size[1]
        if area > best_area:
            best_area = area
            best = region
        if guess_part(region.name) in prefer and area > best_pref_area:
            best_pref_area = area
            best_pref = region
    if best_pref is not None:
        best = best_pref

    if best is not None:
        tile, _ = imaging.crop_region(page_img, best, pad=0)
    else:
        tile = page_img

    w, h = tile.size
    scale = min(side / max(w, 1), side / max(h, 1), 1.0)
    tw, th = max(1, int(w * scale)), max(1, int(h * scale))
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.alpha_composite(tile.resize((tw, th), Image.LANCZOS),
                           ((side - tw) // 2, (side - th) // 2))

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    tmp = out_path + ".tmp.png"
    canvas.save(tmp)
    os.replace(tmp, out_path)
    return out_path


# ---------------------------------------------------------------- 任务

@dataclass
class Job:
    id: str
    asset: Asset
    region_indexes: List[int]
    engine: str
    preset: str
    style: str
    pad: int
    keep_alpha: bool
    out_dir: str
    part_prompts: dict = field(default_factory=dict)
    region_prompts: dict = field(default_factory=dict)
    edit_id: str = ""
    color_lock: bool = False
    doc_id: str = ""
    version_id: str = ""
    on_done: Optional[Callable] = None
    status: str = "pending"
    phase: str = "排队中"
    done: int = 0
    total: int = 0
    current: str = ""
    logs: List[str] = field(default_factory=list)
    error: str = ""
    started: float = 0.0
    finished: float = 0.0
    samples: List[dict] = field(default_factory=list)

    def public(self) -> dict:
        return {
            "id": self.id,
            "status": self.status,
            "phase": self.phase,
            "done": self.done,
            "total": self.total,
            "current": self.current,
            "logs": self.logs[-80:],
            "error": self.error,
            "sourceKey": self.asset.key,
            "engine": self.engine,
            "editId": self.edit_id,
            "docId": self.doc_id,
            "versionId": self.version_id,
            "colorLock": self.color_lock,
            "elapsed": round((self.finished or time.time()) - self.started, 1) if self.started else 0,
            "samples": self.samples[:12],
            "files": {
                "png": f"/media/out?job={self.id}&f=texture.png",
                "atlas": f"/media/out?job={self.id}&f=atlas.atlas",
                "compare": f"/media/out?job={self.id}&f=compare.png",
                "preview": f"/media/out?job={self.id}&f=preview.png",
            } if self.status == "done" else {},
        }

    def log(self, msg: str):
        self.logs.append(f"[{time.strftime('%H:%M:%S')}] {msg}")


def run_job(job: Job, client=None) -> None:
    job.status = "running"
    job.started = time.time()
    try:
        atlas = load_atlas(job.asset.atlas_path)
        page = atlas.pages[0]
        page_img = imaging.load_rgba(job.asset.png_paths[0])
        canvas = page_img.copy()
        base_img = page_img
        source_img = page_img
        edit_meta = None
        if job.edit_id:
            from .library import load_meta
            edit_meta = load_meta(os.path.dirname(os.path.abspath(job.out_dir)), job.edit_id)
            if edit_meta is None:
                raise RuntimeError("要编辑的成品不存在")
            tex_path = os.path.join(job.out_dir, "texture.png")
            if not os.path.exists(tex_path):
                raise RuntimeError("要编辑的成品没有 texture.png")
            canvas = imaging.load_rgba(tex_path)
            if canvas.size != page_img.size:
                canvas = canvas.resize(page_img.size, Image.LANCZOS)
            # 编辑同一成品时，只把当前成品当作“画布”：
            # 未选中的块保留成品现状；选中的块必须重新从原始资产取输入，
            # 不能拿已经被 AI 改过的成品区域再喂给模型，否则会越改越糊。
            base_img = canvas.copy()
            source_img = page_img
            job.log(f"编辑现有成品 {job.edit_id}：选中块从原始资产重绘，未选中块保留当前成品")
            for name in ("newsheet.png", "cover.png", "thumb.png"):
                try:
                    os.remove(os.path.join(job.out_dir, name))
                except FileNotFoundError:
                    pass
            for p in Path(job.out_dir).glob("part_*.png"):
                try:
                    p.unlink()
                except OSError:
                    pass

        targets: List[Region] = [page.regions[i] for i in job.region_indexes]
        job.total = len(targets)
        job.log(f"载入图集 {page.width}×{page.height}，共 {len(page.regions)} 块，本次处理 {len(targets)} 块")

        before_thumbs: List[Image.Image] = []
        after_thumbs: List[Image.Image] = []

        for i, region in enumerate(targets):
            if job.status == "cancelled":
                job.log("任务已取消")
                return
            job.current = region.name
            job.phase = f"重绘 {i + 1}/{len(targets)}"

            # 严格只改选中的图块：不向四周扩 pad，避免把相邻部件边缘一起覆写。
            # 模型需要的四周留白由 ComfyUI 的纯黑方图补足。
            pad = 0
            asset_tile = None
            before_tile = None
            try:
                tile, box = imaging.crop_region(source_img, region, pad=pad)
                # 编辑成品时，模型输入固定取自原始资产；当前成品只用于
                # 保留未选中块，以及提供“改前”的对比缩略图。
                if job.edit_id:
                    before_tile, _ = imaging.crop_region(base_img, region, pad=pad)
                    asset_tile, _ = imaging.crop_region(page_img, region, pad=pad)
                    if not _has_alpha(tile) and asset_tile is not None and _has_alpha(asset_tile):
                        tile = asset_tile
                        job.log(f"{region.name}: 源资产区域无透明信息，改用原始 alpha 基准")
            except Exception as e:
                job.log(f"跳过 {region.name}: {e}")
                job.done = i + 1
                continue
            alpha_ref = asset_tile if asset_tile is not None else tile
            if before_tile is None:
                before_tile = tile

            if job.engine in ("comfy", "gemini") and client is not None:
                prompt = build_part_prompt(
                    region.name, tile.width, tile.height, job.style,
                    part_prompts=job.part_prompts,
                    region_prompt=job.region_prompts.get(region.name, ""),
                )
                negative = build_negative(
                    region.name, job.region_prompts.get(region.name, "") or ""
                )
                new_tile = client.generate(tile, prompt, negative)
            else:
                new_tile = apply_preset(tile, job.preset)

            if new_tile.size != tile.size:
                new_tile = new_tile.resize(tile.size, Image.LANCZOS)
            if job.keep_alpha or _has_alpha(alpha_ref):
                # 源图本身有透明区时，无条件恢复原 alpha；否则用户误关一次
                # “保持透明边”就会生成一个黑色方块，Spine 里无法使用。
                # 颜色不再自动锁定，全部交给逐块提示词控制。
                new_tile = imaging.apply_original_alpha(new_tile, alpha_ref)
            imaging.paste_region(canvas, new_tile, box, region)

            before_thumbs.append(imaging.make_thumb(before_tile, 80))
            after_thumbs.append(imaging.make_thumb(new_tile, 80))
            job.done = i + 1

        job.phase = "写出结果"
        os.makedirs(job.out_dir, exist_ok=True)
        out_png = os.path.join(job.out_dir, "texture.png")
        canvas.save(out_png)
        shutil.copy(job.asset.atlas_path, os.path.join(job.out_dir, "atlas.atlas"))
        job.log("贴图已写出，atlas 原样保留（坐标未变）")

        # 对比图
        try:
            scale = min(1.0, 1400 / max(canvas.width * 2 + 40, 1))
            w = int(canvas.width * scale)
            h = int(canvas.height * scale)
            comp = Image.new("RGBA", (w * 2 + 24, h), (16, 18, 22, 255))
            comp.alpha_composite(base_img.resize((w, h), Image.LANCZOS), (0, 0))
            comp.alpha_composite(canvas.resize((w, h), Image.LANCZOS), (w + 24, 0))
            comp.save(os.path.join(job.out_dir, "compare.png"))
        except Exception as e:
            job.log(f"对比图生成失败: {e}")

        # 逐块前后预览
        try:
            if before_thumbs:
                cols = 6
                rows = (len(before_thumbs) + cols - 1) // cols
                cw, ch = 88, 176
                sheet = Image.new("RGBA", (cols * cw, rows * ch), (16, 18, 22, 255))
                for idx, (b, a) in enumerate(zip(before_thumbs, after_thumbs)):
                    r, c = divmod(idx, cols)
                    sheet.alpha_composite(b, (c * cw + 4, r * ch + 4))
                    sheet.alpha_composite(a, (c * cw + 4, r * ch + 92))
                sheet.save(os.path.join(job.out_dir, "preview.png"))
        except Exception as e:
            job.log(f"预览图生成失败: {e}")

        job.status = "done"
        job.phase = "完成"
        job.finished = time.time()

        # 落盘成品元信息（v2：完整溯源，服务重启后成品库仍能识别来源）
        try:
            from collections import Counter

            from .library import default_display_name, save_meta

            skins = Counter()
            for r in targets:
                skins[skin_prefix(r.name) or "默认"] += 1
            skin_label = ""
            if skins:
                top, cnt = skins.most_common(1)[0]
                if len(skins) == 1 or cnt >= len(targets) * 0.6:
                    skin_label = "默认" if top == "默认" else top + "皮肤"

            if edit_meta is not None:
                # 在现有成品上原地编辑：保留未选中块和原有成品名/溯源信息。
                work = dict(edit_meta.get("work") or {})
                region_names = list(work.get("region_names") or [])
                for r in targets:
                    if r.name not in region_names:
                        region_names.append(r.name)
                region_prompts = dict(work.get("region_prompts") or {})
                for r in targets:
                    text = (job.region_prompts.get(r.name) or "").strip()
                    if text:
                        region_prompts[r.name] = text
                    else:
                        region_prompts.pop(r.name, None)
                work.pop("edit_prompts", None)
                work.update({
                    "engine": job.engine,
                    "preset": job.preset,
                    "style": job.style,
                    "pad": job.pad,
                    "keep_alpha": job.keep_alpha,
                    "processed": len(region_names),
                    "total_regions": work.get("total_regions") or len(page.regions),
                    "skin_label": work.get("skin_label") or skin_label,
                    "part_prompts": job.part_prompts or work.get("part_prompts") or {},
                    "region_prompts": region_prompts,
                    "color_lock": False,
                    "color_lock_regions": [],
                    "region_names": region_names[:1200],
                    "seconds": round(job.finished - job.started, 1) if job.started else None,
                    "started_at": job.started,
                    "finished_at": job.finished,
                })
                meta = dict(edit_meta)
                meta["status"] = job.status
                meta["work"] = work
                # display_name / note / source 保持原样
            else:
                meta = {
                    "schema": 2,
                    "id": job.id,
                    "display_name": default_display_name(job.asset.name, skin_label, job.finished),
                    "note": "",
                    "status": job.status,
                    "source": {
                        "key": job.asset.key,
                        "group": job.asset.group,
                        "name": job.asset.name,
                        "atlas_path": job.asset.atlas_path,
                        "atlas": os.path.basename(job.asset.atlas_path),
                        "skel_path": job.asset.skel_path,
                        "skel": os.path.basename(job.asset.skel_path) if job.asset.skel_path else None,
                        "json_path": job.asset.json_path,
                        "json": os.path.basename(job.asset.json_path) if job.asset.json_path else None,
                        "png": [os.path.basename(p) for p in job.asset.png_paths],
                        "png_paths": list(job.asset.png_paths),
                        "spine_version": job.asset.spine_version,
                        "canvas": [page.width, page.height],
                    },
                    "work": {
                        "engine": job.engine,
                        "preset": job.preset,
                        "style": job.style,
                        "pad": job.pad,
                        "keep_alpha": job.keep_alpha,
                        "processed": len(targets),
                        "total_regions": len(page.regions),
                        "skin_label": skin_label,
                        "part_prompts": job.part_prompts,
                        "region_prompts": job.region_prompts,
                        "color_lock": False,
                        "color_lock_regions": [],
                        "region_names": [r.name for r in targets][:1200],
                        "seconds": round(job.finished - job.started, 1) if job.started else None,
                        "started_at": job.started,
                        "finished_at": job.finished,
                    },
                }
            # save_meta 的 out_dir 是成品根目录（内部再拼 job id），
            # 这里必须传父目录，否则会写成 out/<jid>/<jid>/meta.json
            out_root = os.path.dirname(os.path.abspath(job.out_dir))
            if os.path.basename(os.path.abspath(job.out_dir)) != job.id:
                out_root = job.out_dir
            save_meta(out_root, job.id, meta)
            if job.on_done is not None:
                job.on_done(meta)
                job.log("已保存到文件库")
        except Exception as e:
            job.log(f"元信息写入失败: {e}")
        job.log(f"完成，用时 {job.finished - job.started:.1f}s")
    except Exception as e:
        job.status = "error"
        job.error = f"{e}"
        job.phase = "出错"
        job.finished = time.time()
        job.log("ERROR " + traceback.format_exc(limit=3))
