# -*- coding: utf-8 -*-
"""本地材质重绘引擎（非 AI）。

两个用途：
1. 在还没下载生成模型时，先把整条管线跑通、可视化验证；
2. 处理"只换配色/材质色调"这类需求，速度快且绝不会跑形。
"""
from __future__ import annotations

import random
from typing import Dict

import numpy as np
from PIL import Image, ImageEnhance

# hue 以 PIL 的 0-255 色环计，约 85 ≈ 120°
PRESETS: Dict[str, dict] = {
    "原样": dict(hue=0, sat=1.0, val=1.0, contrast=1.0, tint=None, tint_a=0.0, grain=0),
    "暗黑金属": dict(hue=-8, sat=0.45, val=0.82, contrast=1.22, tint=(70, 92, 124), tint_a=0.20, grain=4),
    "冰霜": dict(hue=88, sat=0.85, val=1.10, contrast=1.06, tint=(120, 200, 255), tint_a=0.22, grain=2),
    "烈焰": dict(hue=-26, sat=1.18, val=1.06, contrast=1.14, tint=(255, 120, 40), tint_a=0.18, grain=3),
    "黄金": dict(hue=-18, sat=1.22, val=1.10, contrast=1.10, tint=(255, 205, 90), tint_a=0.24, grain=2),
    "毒沼": dict(hue=52, sat=1.05, val=0.94, contrast=1.10, tint=(120, 170, 60), tint_a=0.20, grain=5),
    "水墨": dict(hue=0, sat=0.18, val=1.02, contrast=1.18, tint=(60, 62, 70), tint_a=0.16, grain=1),
    "Q版糖果": dict(hue=10, sat=1.35, val=1.14, contrast=0.98, tint=(255, 190, 220), tint_a=0.16, grain=1),
    "赛博霓虹": dict(hue=60, sat=1.25, val=0.96, contrast=1.20, tint=(120, 80, 255), tint_a=0.22, grain=4),
}


def _scale_channel(ch: Image.Image, factor: float) -> Image.Image:
    if factor == 1.0:
        return ch
    lut = [max(0, min(255, int(i * factor))) for i in range(256)]
    return ch.point(lut)


def _hsv_shift(rgb: Image.Image, hue: int, sat: float, val: float) -> Image.Image:
    hsv = rgb.convert("HSV")
    h, s, v = hsv.split()
    if hue:
        h = h.point(lambda x: (x + hue) % 256)
    s = _scale_channel(s, sat)
    v = _scale_channel(v, val)
    return Image.merge("HSV", (h, s, v)).convert("RGB")


def _add_grain(rgb: Image.Image, amount: int) -> Image.Image:
    if amount <= 0:
        return rgb
    arr = np.asarray(rgb).astype(np.int16)
    noise = np.random.randint(-amount, amount + 1, arr.shape[:2], dtype=np.int16)
    arr = np.clip(arr + noise[..., None], 0, 255).astype(np.uint8)
    return Image.fromarray(arr, "RGB")


def apply_preset(img: Image.Image, preset: str, jitter: bool = True) -> Image.Image:
    """按预设重绘一块切图，保留原 alpha。"""
    cfg = PRESETS.get(preset)
    if cfg is None:
        cfg = PRESETS["原样"]

    rgba = img.convert("RGBA")
    alpha = rgba.getchannel("A")
    rgb = rgba.convert("RGB")

    hue = cfg["hue"]
    sat = cfg["sat"]
    val = cfg["val"]

    if jitter and preset != "原样":
        hue += random.randint(-5, 5)
        sat *= random.uniform(0.96, 1.05)
        val *= random.uniform(0.97, 1.03)

    out = _hsv_shift(rgb, hue, sat, val)

    if cfg["contrast"] != 1.0:
        out = ImageEnhance.Contrast(out).enhance(cfg["contrast"])

    if cfg["tint"]:
        overlay = Image.new("RGB", out.size, cfg["tint"])
        out = Image.blend(out, overlay, cfg["tint_a"])

    out = _add_grain(out, cfg["grain"])

    out = out.convert("RGBA")
    out.putalpha(alpha)
    return out


def preset_names() -> list:
    return list(PRESETS.keys())
