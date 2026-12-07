# -*- coding: utf-8 -*-
"""Google Gemini 图像编辑（nano-banana）客户端。

和 ComfyUI 引擎共用同一套输入输出约定：
  输入 PIL RGBA 小块 → 输出同尺寸 RGBA。
  透明区先铺中灰，取回后按原比例裁切，交上层 resize + alpha 约束。

Gemini 没有独立的负向提示词参数，负面词会被拼成"画面中不要出现：…"。
"""
from __future__ import annotations

import base64
import json
import urllib.error
import urllib.parse
import urllib.request
from io import BytesIO
from typing import Optional, Tuple

from PIL import Image

BG_FILL = (128, 128, 128)

DEFAULT_MODEL = "gemini-2.5-flash-image"
DEFAULT_BASE = "https://generativelanguage.googleapis.com/v1beta"

MODELS = [
    ("gemini-2.5-flash-image", "nano-banana · 快（推荐）"),
    ("gemini-3-pro-image-preview", "nano-banana Pro · 质量更高"),
]


class GeminiEngine:
    def __init__(self, api_key: str = "", model: str = DEFAULT_MODEL,
                 base_url: str = DEFAULT_BASE, timeout: int = 180, max_side: int = 1024):
        self.api_key = (api_key or "").strip()
        self.model = (model or DEFAULT_MODEL).strip()
        self.base_url = (base_url or DEFAULT_BASE).rstrip("/")
        self.timeout = timeout
        self.max_side = int(max_side)

    # ---------- 状态 ----------
    def available(self) -> Tuple[bool, str]:
        if not self.api_key:
            return False, "还没有填写 Gemini API Key"
        return True, f"{self.model} 已配置"

    # ---------- 像素预处理 ----------
    def _prepare(self, img: Image.Image):
        """限尺寸 → 铺灰底 → 补成 32 倍数方图。返回（送图, 原内容框）。"""
        if img.mode != "RGBA":
            img = img.convert("RGBA")

        w, h = img.size
        scale = min(1.0, float(self.max_side) / max(1, max(w, h)))
        if scale < 1.0:
            w2 = max(1, int(round(w * scale)))
            h2 = max(1, int(round(h * scale)))
            img = img.resize((w2, h2), Image.LANCZOS)
            w, h = w2, h2

        side = max(64, ((max(w, h) + 31) // 32) * 32)
        canvas = Image.new("RGBA", (side, side), (BG_FILL[0], BG_FILL[1], BG_FILL[2], 255))
        ox = (side - w) // 2
        oy = (side - h) // 2
        canvas.alpha_composite(img, (ox, oy))
        return canvas.convert("RGB"), (ox, oy, ox + w, oy + h)

    # ---------- 主流程 ----------
    def generate(self, img: Image.Image, prompt: str, negative: str = "") -> Image.Image:
        if not self.api_key:
            raise RuntimeError("没有填写 Gemini API Key")

        src, box = self._prepare(img)
        buf = BytesIO()
        src.save(buf, format="PNG")
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")

        text = prompt
        if negative.strip():
            words = negative.replace(",", "、").replace("，", "、")
            text += f"\n\n画面中绝对不要出现：{words}"

        body = {
            "contents": [{
                "role": "user",
                "parts": [
                    {"text": text},
                    {"inline_data": {"mime_type": "image/png", "data": b64}},
                ],
            }],
            "generationConfig": {"responseModalities": ["TEXT", "IMAGE"], "temperature": 1.0},
        }

        url = f"{self.base_url}/models/{urllib.parse.quote(self.model)}:generateContent"
        req = urllib.request.Request(
            url,
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-goog-api-key": self.api_key},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                data = json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:600]
            hint = ""
            if e.code in (400, 403):
                hint = "（API Key 可能无效或没开通该模型）"
            elif e.code == 429:
                hint = "（请求太频繁或额度用完了）"
            raise RuntimeError(f"Gemini HTTP {e.code}{hint}: {detail}")
        except urllib.error.URLError as e:
            raise RuntimeError(f"连不上 Gemini（检查网络/代理）: {e.reason}")

        out = self._pick_image(data)
        if out is None:
            block = (data.get("promptFeedback") or {}).get("blockReason")
            if block:
                raise RuntimeError(f"内容被拦截：{block}")
            raise RuntimeError("Gemini 没有返回图片")

        # 缩放到送图尺寸再裁回原区域
        if out.size != src.size:
            out = out.resize(src.size, Image.LANCZOS)
        try:
            out = out.crop(box)
        except Exception:
            pass
        return out

    @staticmethod
    def _pick_image(data: dict) -> Optional[Image.Image]:
        for cand in data.get("candidates") or []:
            content = cand.get("content") or {}
            for part in content.get("parts") or []:
                inline = part.get("inlineData") or part.get("inline_data")
                if not inline:
                    continue
                raw = inline.get("data")
                if not raw:
                    continue
                try:
                    return Image.open(BytesIO(base64.b64decode(raw))).convert("RGBA")
                except Exception:
                    continue
        return None

    # ---------- 连通性测试 ----------
    def test(self) -> Tuple[bool, str]:
        """发一张 64×64 的小图，确认 key、模型名和网络都通。"""
        if not self.api_key:
            return False, "还没有填写 API Key"
        try:
            probe = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
            probe.paste((200, 60, 60, 255), (16, 16, 48, 48))
            self.max_side = 64
            out = self.generate(probe, "把红色方块改成蓝色方块，只改颜色。")
            return True, f"{self.model} 连接正常，返回 {out.width}×{out.height}"
        except Exception as e:
            return False, str(e)[:300]
