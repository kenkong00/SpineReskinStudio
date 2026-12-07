# -*- coding: utf-8 -*-
"""Spine atlas 解析器。

只做两件事：把 atlas 文本读成结构化数据（用于裁切和界面展示），
以及把结构化数据写回文本（仅在需要重新打包时使用）。

设计原则：原样保留，不做任何"智能修正"。因为我们的换皮是原位贴回，
atlas 通常一个字节都不用改。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import List, Tuple

_IMAGE_RE = re.compile(r"\.(png|jpe?g|webp|gif|bmp)$", re.I)


@dataclass
class Region:
    name: str
    rotate: str = "false"
    xy: Tuple[int, int] = (0, 0)
    size: Tuple[int, int] = (0, 0)
    orig: Tuple[int, int] = (0, 0)
    offset: Tuple[int, int] = (0, 0)
    index: int = -1
    raw_extra: List[str] = field(default_factory=list)

    @property
    def rotated(self) -> bool:
        r = str(self.rotate).strip().lower()
        return r not in ("false", "0", "none", "")

    @property
    def degrees(self) -> int:
        r = str(self.rotate).strip().lower()
        if r in ("false", "0", "none", ""):
            return 0
        if r in ("true", "90"):
            return 90
        if r in ("180", "270"):
            return int(r)
        try:
            return int(float(r))
        except ValueError:
            return 90

    @property
    def storage_size(self) -> Tuple[int, int]:
        """该 region 在图集 PNG 上实际占用的像素宽高。"""
        w, h = self.size
        if self.degrees in (90, 270):
            return h, w
        return w, h

    def to_lines(self) -> List[str]:
        lines = [self.name]
        lines.append(f"  rotate: {self.rotate}")
        lines.append(f"  xy: {self.xy[0]}, {self.xy[1]}")
        lines.append(f"  size: {self.size[0]}, {self.size[1]}")
        lines.append(f"  orig: {self.orig[0]}, {self.orig[1]}")
        lines.append(f"  offset: {self.offset[0]}, {self.offset[1]}")
        lines.append(f"  index: {self.index}")
        for e in self.raw_extra:
            lines.append("  " + e)
        return lines


@dataclass
class Page:
    texture: str
    width: int = 0
    height: int = 0
    props: List[str] = field(default_factory=list)
    regions: List[Region] = field(default_factory=list)

    def to_text(self) -> str:
        out = [self.texture]
        for p in self.props:
            out.append(p)
        for r in self.regions:
            out.extend(r.to_lines())
        return "\n".join(out)


@dataclass
class Atlas:
    pages: List[Page] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)

    @property
    def region_count(self) -> int:
        return sum(len(p.regions) for p in self.pages)

    def to_text(self) -> str:
        return "\n\n".join(p.to_text() for p in self.pages) + "\n"


def _pair(value: str, cast=int) -> Tuple[int, int]:
    parts = [x.strip() for x in value.split(",")]
    if len(parts) < 2:
        return (0, 0)
    try:
        return (cast(float(parts[0])), cast(float(parts[1])))
    except ValueError:
        return (0, 0)


def parse_atlas(text: str) -> Atlas:
    atlas = Atlas()
    page: Page | None = None
    region: Region | None = None
    # 尚未归属到 region 的 page 属性行
    page_props: List[str] = []

    for raw in text.splitlines():
        line = raw.rstrip("\r")
        stripped = line.strip()

        if not stripped:
            region = None
            continue

        is_prop = ":" in stripped
        indented = line[:1] in (" ", "\t")

        # 新的名字行：不缩进、不含冒号
        if not is_prop and not indented:
            looks_like_texture = bool(_IMAGE_RE.search(stripped))
            if looks_like_texture or page is None:
                page = Page(texture=stripped)
                page.props = page_props
                page_props = []
                atlas.pages.append(page)
                region = None
                continue
            region = Region(name=stripped)
            if page is None:
                page = Page(texture="unknown.png")
                atlas.pages.append(page)
            page.regions.append(region)
            continue

        if not is_prop:
            # 无冒号但缩进，视为 region 名的续行，忽略
            continue

        key, _, value = stripped.partition(":")
        key = key.strip().lower()
        value = value.strip()

        if region is None:
            # 属于 page 段
            if key == "size":
                page.width, page.height = _pair(value)
                page_props.append(f"size: {value}")
            else:
                page_props.append(f"{key}: {value}")
            continue

        if key == "rotate":
            region.rotate = value
        elif key == "xy":
            region.xy = _pair(value)
        elif key == "size":
            region.size = _pair(value)
        elif key == "orig":
            region.orig = _pair(value)
        elif key == "offset":
            region.offset = _pair(value)
        elif key == "index":
            try:
                region.index = int(float(value))
            except ValueError:
                region.index = -1
        else:
            region.raw_extra.append(f"{key}: {value}")

    # 收尾：没写 orig 的用 size 兜底
    for p in atlas.pages:
        if p.width == 0 or p.height == 0:
            atlas.warnings.append(f"page {p.texture} 缺少 size 声明")
        for r in p.regions:
            if r.orig == (0, 0):
                r.orig = r.size
            if r.size == (0, 0):
                atlas.warnings.append(f"region {r.name} 尺寸为 0，已跳过")
    return atlas


def load_atlas(path: str) -> Atlas:
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return parse_atlas(f.read())


def guess_skin(region_name: str) -> str:
    """从 'B/b_armyou1' 这类名字里取出皮肤前缀。"""
    if "/" in region_name:
        return region_name.split("/", 1)[0]
    return ""
