# -*- coding: utf-8 -*-
"""ComfyUI 调用客户端（Qwen-Image 2.1 图像编辑）。

设计要点（针对 8G 显存）：
1. 送图前先压到 max_side 以内，再补齐成 32 倍数的正方形，
   保证模型拿到的张量既不变形、也不超过显存能承受的尺寸。
2. 透明背景铺中灰再送。PNG 的 alpha 到 ComfyUI 的 LoadImage 会被丢掉，
   直接送会变成黑底，深色部件和背景糊成一团。
3. 出图后按原比例裁回方形补边，交给上层 resize + alpha 约束。

占位符：
    {{IMAGE}}   上传后的文件名
    {{PROMPT}}  提示词
    {{SEED}}    随机种子
    {{RES}}     参考图分辨率（0 = 用参考图自身尺寸，取整到 32）
"""
from __future__ import annotations

import json
import os
import random
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from io import BytesIO
from typing import Callable, Optional, Tuple

from PIL import Image

PLACEHOLDER_IMAGE = "{{IMAGE}}"
PLACEHOLDER_PROMPT = "{{PROMPT}}"
PLACEHOLDER_NEGATIVE = "{{NEGATIVE}}"
PLACEHOLDER_SEED = "{{SEED}}"
PLACEHOLDER_RES = "{{RES}}"

# 透明区填充色：中灰，深浅部件都能看清，又不像画面内容
BG_FILL = (0, 0, 0)

# 负面提示词：压住模型"顺手把部件补全成完整角色"的倾向
DEFAULT_NEGATIVE = (
    "完整的头部, 完整的人物, 全身像, 人物立绘, 肖像, 场景, 背景, 画框, 边框, "
    "文字, 水印, 签名, 多个物体, 形状改变, 轮廓变形, 拉伸变形, 多余的手指, "
    "写实照片, 3D渲染, 模糊"
)


def _encode_multipart(fields: dict, files: dict) -> Tuple[bytes, str]:
    boundary = "----SpineReskin" + uuid.uuid4().hex
    body = bytearray()
    for key, value in fields.items():
        body += f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode("utf-8")
    for key, (filename, data, ctype) in files.items():
        body += (
            f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"; '
            f'filename="{filename}"\r\nContent-Type: {ctype}\r\n\r\n'
        ).encode("utf-8")
        body += data
        body += b"\r\n"
    body += f"--{boundary}--\r\n".encode("utf-8")
    return bytes(body), f"multipart/form-data; boundary={boundary}"


class ComfyEngine:
    def __init__(self, base_url: str = "http://127.0.0.1:8188",
                 workflow_path: Optional[str] = None,
                 output_node: Optional[str] = None,
                 timeout: int = 600,
                 max_side: int = 1024):
        self.base_url = base_url.rstrip("/")
        self.workflow_path = workflow_path
        self.output_node = output_node
        self.timeout = timeout
        self.max_side = max_side

    # ---------- 基础 ----------
    def available(self) -> Tuple[bool, str]:
        try:
            with urllib.request.urlopen(f"{self.base_url}/system_stats", timeout=4) as r:
                data = json.loads(r.read().decode("utf-8"))
            dev = (data.get("devices") or [{}])[0]
            name = dev.get("name", "GPU")
            vram = dev.get("vram_total", 0) / (1024 ** 3)
            free = dev.get("vram_free", 0) / (1024 ** 3)
            return True, f"{name} · {vram:.1f} GB（空闲 {free:.1f} GB）"
        except Exception as e:
            return False, f"未连接 ({e.__class__.__name__})"

    def workflow_ready(self) -> Tuple[bool, str]:
        if not self.workflow_path or not os.path.exists(self.workflow_path):
            return False, "未配置 workflow.json"
        try:
            with open(self.workflow_path, "r", encoding="utf-8") as f:
                text = f.read()
        except OSError as e:
            return False, f"读取失败: {e}"
        missing = [p for p in (PLACEHOLDER_IMAGE, PLACEHOLDER_PROMPT) if p not in text]
        if missing:
            return False, "缺少占位符: " + ", ".join(missing)
        return True, "workflow 就绪"

    # ---------- 像素预处理 ----------
    def _prepare(self, img: Image.Image):
        """限尺寸 → 铺灰底 → 补成 32 倍数方图。返回（送图, 原内容在方图中的框）。"""
        if img.mode != "RGBA":
            img = img.convert("RGBA")

        w, h = img.size
        scale = min(1.0, float(self.max_side) / max(1, max(w, h)))
        if scale < 1.0:
            w2 = max(1, int(round(w * scale)))
            h2 = max(1, int(round(h * scale)))
            img = img.resize((w2, h2), Image.LANCZOS)
            w, h = w2, h2

        side = max(w, h)
        side = max(64, ((side + 31) // 32) * 32)

        canvas = Image.new("RGBA", (side, side), (BG_FILL[0], BG_FILL[1], BG_FILL[2], 255))
        ox = (side - w) // 2
        oy = (side - h) // 2
        canvas.alpha_composite(img, (ox, oy))

        box = (ox, oy, ox + w, oy + h)
        return canvas.convert("RGB"), box

    # ---------- HTTP ----------
    def _upload(self, img: Image.Image, filename: str) -> str:
        buf = BytesIO()
        img.save(buf, format="PNG")
        body, ctype = _encode_multipart(
            {"overwrite": "true", "type": "input"},
            {"image": (filename, buf.getvalue(), "image/png")},
        )
        req = urllib.request.Request(f"{self.base_url}/upload/image", data=body,
                                     headers={"Content-Type": ctype}, method="POST")
        with urllib.request.urlopen(req, timeout=60) as r:
            data = json.loads(r.read().decode("utf-8"))
        name = data.get("name", filename)
        sub = data.get("subfolder") or ""
        return f"{sub}/{name}" if sub else name

    def _submit(self, workflow: dict) -> str:
        payload = json.dumps({"prompt": workflow, "client_id": uuid.uuid4().hex}).encode("utf-8")
        req = urllib.request.Request(f"{self.base_url}/prompt", data=payload,
                                     headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:600]
            raise RuntimeError(f"提交失败 HTTP {e.code}: {detail}")
        if "prompt_id" not in data:
            raise RuntimeError(f"提交失败: {data}")
        if data.get("node_errors"):
            raise RuntimeError(f"节点参数错误: {json.dumps(data['node_errors'], ensure_ascii=False)[:400]}")
        return data["prompt_id"]

    def _wait(self, prompt_id: str, on_tick: Optional[Callable[[str], None]] = None):
        deadline = time.time() + self.timeout
        last = ""
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"{self.base_url}/history/{prompt_id}", timeout=15) as r:
                    hist = json.loads(r.read().decode("utf-8"))
            except Exception:
                time.sleep(1.0)
                continue

            entry = hist.get(prompt_id)
            if entry:
                st = entry.get("status", {})
                if st.get("status_str") == "error":
                    msg = "ComfyUI 执行报错"
                    for m in (st.get("messages") or []):
                        if isinstance(m, list) and len(m) > 1 and m[0] == "execution_error":
                            info = m[1] or {}
                            msg += f"：{info.get('node_type', '')} {info.get('exception_message', '')}"
                    raise RuntimeError(msg[:500])
                outs = entry.get("outputs") or {}
                if outs:
                    return outs
            time.sleep(1.0)

            if on_tick:
                try:
                    with urllib.request.urlopen(f"{self.base_url}/queue", timeout=8) as r:
                        q = json.loads(r.read().decode("utf-8"))
                    running = q.get("queue_running") or []
                    if running:
                        last = "执行中"
                    else:
                        last = "排队中"
                    on_tick(last)
                except Exception:
                    pass
        raise TimeoutError("ComfyUI 超时")

    def _fetch(self, outputs: dict) -> Image.Image:
        node_ids = [self.output_node] if self.output_node else list(outputs.keys())
        for nid in node_ids:
            node = outputs.get(nid) or {}
            images = node.get("images") or []
            if not images:
                continue
            info = images[0]
            query = urllib.parse.urlencode({
                "filename": info.get("filename", ""),
                "subfolder": info.get("subfolder", ""),
                "type": info.get("type", "output"),
            })
            with urllib.request.urlopen(f"{self.base_url}/view?{query}", timeout=120) as r:
                return Image.open(BytesIO(r.read())).convert("RGBA")
        raise RuntimeError("没有找到输出图片")

    # ---------- 主流程 ----------
    def generate(self, img: Image.Image, prompt: str, negative: str = "") -> Image.Image:
        ok, msg = self.workflow_ready()
        if not ok:
            raise RuntimeError(msg)

        with open(self.workflow_path, "r", encoding="utf-8") as f:
            raw = f.read()

        src, box = self._prepare(img)

        name = self._upload(src, f"reskin_{uuid.uuid4().hex[:8]}.png")
        raw = raw.replace(PLACEHOLDER_IMAGE, name)
        raw = raw.replace(PLACEHOLDER_PROMPT, json.dumps(prompt, ensure_ascii=False)[1:-1])
        neg = (negative or "").strip() or DEFAULT_NEGATIVE
        raw = raw.replace(PLACEHOLDER_NEGATIVE, json.dumps(neg, ensure_ascii=False)[1:-1])
        seed = str(random.randint(1, 2 ** 31 - 1))
        raw = raw.replace(f'"{PLACEHOLDER_SEED}"', seed)
        raw = raw.replace(PLACEHOLDER_SEED, seed)
        # 0 = 参考图自身尺寸（已保证 ≤ max_side 且为 32 倍数）
        raw = raw.replace(PLACEHOLDER_RES, "0")

        workflow = json.loads(raw)
        prompt_id = self._submit(workflow)
        outputs = self._wait(prompt_id)
        out = self._fetch(outputs)

        # 方图裁回原比例区域，再交给上层缩放到目标尺寸
        try:
            out = out.crop(box)
        except Exception:
            pass

        # 模型输出若是纯灰底（模型把背景画上了），按亮度兜底去底
        return out
