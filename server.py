# -*- coding: utf-8 -*-
"""Spine Reskin Studio 本地服务。

浏览版面：资源库挂载多个文件夹，只读扫描 Spine 资产。
文件库：工具编辑过的换装文件（一个文件下多个成品），存 work/library。
"""
from __future__ import annotations

import json
import mimetypes
import os
import posixpath
import re
import sys
import threading
import time
import traceback
import urllib.parse
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image

from core import browse, docs, imaging, library, pipeline
from core.engine_comfy import ComfyEngine
from core.engine_gemini import DEFAULT_BASE as GEMINI_BASE
from core.engine_gemini import DEFAULT_MODEL as GEMINI_MODEL
from core.engine_gemini import MODELS as GEMINI_MODELS
from core.engine_gemini import GeminiEngine
from core.engine_mock import preset_names
from core.prompt import STYLE_PRESETS, build_negative, build_part_prompt, suggest_prompt

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
WORK_DIR = BASE_DIR / "work"
CACHE_DIR = WORK_DIR / "cache"
OUT_DIR = WORK_DIR / "out"          # 旧成品目录，启动时迁移进 library
LIB_DIR = WORK_DIR / "library"      # 文件库
PROJECTS_DIR = WORK_DIR / "projects"
CONFIG_PATH = BASE_DIR / "config.json"

DEFAULT_CONFIG = {
    "spine_root": r"L:\AI work\spine换装AI修改\spine",
    "mounts": [],
    "host": "127.0.0.1",
    "port": 8777,
    "comfy_url": "http://127.0.0.1:8188",
    "comfy_workflow": str(BASE_DIR / "workflow" / "qwen_edit_api.json"),
    "comfy_output_node": "",
    "comfy_max_side": 1024,
    "gemini_api_key": "",
    "gemini_model": GEMINI_MODEL,
    "gemini_base": GEMINI_BASE,
    "gemini_max_side": 1024,
    "active_engine": "comfy",
}

STATE_LOCK = threading.Lock()
ASSETS: dict[str, pipeline.Asset] = {}
ASSET_PAYLOADS: dict[str, dict] = {}
JOBS: dict[str, pipeline.Job] = {}
SOURCE_RIGS: dict[str, "RigRef"] = {}
CURRENT_JOB: str | None = None
STORE: docs.Store | None = None


class RigRef:
    def __init__(self, jid: str, asset, out_dir: str, status: str = "done", meta: dict | None = None):
        self.id = jid
        self.asset = asset
        self.out_dir = out_dir
        self.status = status
        self.meta = meta or {}


def _asset_from_source(src: dict) -> pipeline.Asset | None:
    atlas_path = src.get("atlas_path") or ""
    if not atlas_path or not os.path.exists(atlas_path):
        return None
    pngs = [p for p in (src.get("png_paths") or []) if p and os.path.exists(p)]
    if not pngs:
        p = os.path.splitext(atlas_path)[0] + ".png"
        if os.path.exists(p):
            pngs = [p]
    if not pngs:
        return None
    return pipeline.Asset(
        key=src.get("key") or "",
        name=src.get("name") or os.path.basename(os.path.dirname(atlas_path)),
        directory=os.path.dirname(atlas_path),
        atlas_path=atlas_path,
        png_paths=pngs,
        skel_path=src.get("skel_path"),
        json_path=src.get("json_path"),
        group=src.get("group") or "",
        spine_version=src.get("spine_version"),
        canvas=tuple(src.get("canvas") or (0, 0)),
    )


def _asset_from_browse(a: dict) -> pipeline.Asset:
    return pipeline.Asset(
        key=a.get("key") or a.get("id"),
        name=a.get("name") or "asset",
        directory=a.get("dir") or "",
        atlas_path=a.get("atlas") or "",
        png_paths=list(a.get("pngPaths") or []),
        skel_path=a.get("skel") if a.get("binary") else None,
        json_path=None if a.get("binary") else a.get("skel"),
        group=a.get("cat") or "",
        spine_version=a.get("version") or None,
        canvas=tuple(a.get("canvas") or (0, 0)),
    )


def _asset_meta(asset) -> dict:
    return {
        "key": asset.key,
        "group": asset.group,
        "name": asset.name,
        "atlas_path": asset.atlas_path,
        "atlas": os.path.basename(asset.atlas_path),
        "skel_path": asset.skel_path,
        "skel": os.path.basename(asset.skel_path) if asset.skel_path else None,
        "json_path": asset.json_path,
        "json": os.path.basename(asset.json_path) if asset.json_path else None,
        "png_paths": list(asset.png_paths),
        "png": [os.path.basename(p) for p in asset.png_paths],
        "spine_version": asset.spine_version,
        "canvas": list(asset.canvas),
    }


def load_config() -> dict:
    cfg = dict(DEFAULT_CONFIG)
    if CONFIG_PATH.exists():
        try:
            cfg.update(json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
        except Exception:
            pass
    mounts = browse.normalize_mounts(cfg)
    if mounts != cfg.get("mounts"):
        cfg["mounts"] = mounts
        try:
            CONFIG_PATH.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass
    return cfg


CONFIG = load_config()
STORE = docs.Store(str(LIB_DIR), str(OUT_DIR))


def mounts() -> list[dict]:
    return browse.normalize_mounts(CONFIG)


def refresh_assets():
    global ASSETS, ASSET_PAYLOADS
    items: list[pipeline.Asset] = []
    for a in browse.scan_all(mounts()):
        items.append(_asset_from_browse(a))
    # 已有 meta 里引用、但当前挂载扫描不到的源（例如素材文件夹被临时移走）
    for doc in STORE.all():
        src = doc.get("source") or {}
        key = src.get("key")
        if key and not any(x.key == key for x in items):
            asset = _asset_from_source(src)
            if asset is not None:
                items.append(asset)
    ASSETS = {a.key: a for a in items}
    ASSET_PAYLOADS = {}
    return items


def _version_index() -> dict[str, tuple[str, Path, dict]]:
    """vid -> (docId, versionDir, versionEntry)。文件不多，直接扫。"""
    index: dict[str, tuple[str, Path, dict]] = {}
    for doc in STORE.all():
        for v in doc.get("versions") or []:
            vid = v.get("id")
            if vid:
                index[vid] = (doc["id"], STORE.version_dir(doc["id"], vid), v)
    return index


def version_dir(jid: str) -> Path | None:
    hit = _version_index().get(jid)
    return hit[1] if hit else None


def load_rig(jid: str):
    rig = SOURCE_RIGS.get(jid)
    if rig is not None:
        return rig
    job = JOBS.get(jid)
    if job is not None:
        meta = library.load_meta(str(STORE.versions_dir(job.doc_id)), jid) if job.doc_id else None
        if meta:
            asset = _asset_from_source(meta.get("source") or {}) or job.asset
            return RigRef(jid, asset, job.out_dir, meta.get("status", "done"), meta)
        return job

    hit = _version_index().get(jid)
    if not hit:
        return None
    doc_id, vdir, ver = hit
    meta = library.load_meta(str(STORE.versions_dir(doc_id)), jid)
    if meta is None:
        return None
    asset = _asset_from_source(meta.get("source") or {})
    if asset is None:
        asset = ASSETS.get((meta.get("source") or {}).get("key") or "")
    if asset is None:
        return None
    return RigRef(jid, asset, str(vdir), ver.get("status", "done"), meta)


def source_rig_id(key: str) -> str:
    return "src_" + uuid.uuid5(uuid.NAMESPACE_URL, "spine-asset:" + key).hex[:12]


def load_source_rig(key: str):
    asset = ASSETS.get(key)
    if asset is None:
        refresh_assets()
        asset = ASSETS.get(key)
    if asset is None:
        # 只在文件库里存在（源目录改了位置）
        doc = STORE.find_by_key(key)
        if doc is not None:
            asset = _asset_from_source(doc.get("source") or {})
    if asset is None:
        return None
    rid = source_rig_id(key)
    rig = SOURCE_RIGS.get(rid)
    if rig is None:
        meta = {"id": rid, "display_name": asset.name + "（原始）", "status": "source",
                "source": _asset_meta(asset), "work": {}}
        rig = RigRef(rid, asset, "", "source", meta)
        SOURCE_RIGS[rid] = rig
    return rig


def _key_digest(key: str) -> str:
    return uuid.uuid5(uuid.NAMESPACE_URL, "spine-prompts:" + key).hex[:16]


def prompts_path(key: str) -> Path:
    return PROJECTS_DIR / (_key_digest(key) + ".json")


def load_prompts(key: str) -> dict:
    p = prompts_path(key)
    if not p.exists():
        return {}
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        prompts = data.get("prompts") or {}
        return {str(k): str(v) for k, v in prompts.items() if str(v).strip()}
    except Exception:
        return {}


def save_prompts(key: str, prompts: dict) -> None:
    PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
    clean = {}
    for k, v in (prompts or {}).items():
        text = str(v or "").strip()
        if text:
            clean[str(k)] = text[:4000]
    data = {"key": key, "name": os.path.basename(key), "prompts": clean, "updated": time.time()}
    p = prompts_path(key)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, p)


def json_bytes(obj) -> bytes:
    return json.dumps(obj, ensure_ascii=False).encode("utf-8")


def _clean_prompts(raw) -> dict:
    out = {}
    if isinstance(raw, dict):
        for k, v in raw.items():
            text = str(v or "").strip()
            if text:
                out[str(k)] = text[:4000]
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "SpineReskinStudio/2.0"

    def log_message(self, fmt, *args):
        if "/api/job?" in self.path:
            return
        print("[%s] %s" % (time.strftime("%H:%M:%S"), fmt % args))

    # ---------------- 工具 ----------------
    def _send(self, code: int, body: bytes, ctype: str = "application/json; charset=utf-8",
              cache: str = "no-store", extra: dict | None = None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("Access-Control-Allow-Origin", "*")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, obj, code: int = 200):
        self._send(code, json_bytes(obj))

    def _err(self, msg: str, code: int = 400):
        self._json({"ok": False, "error": msg}, code)

    def _query(self) -> dict:
        parsed = urllib.parse.urlparse(self.path)
        return {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}

    # ---------------- GET ----------------
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        try:
            if path == "/api/state":
                return self.api_state()
            if path == "/api/browse":
                return self.api_browse()
            if path == "/api/browse/search":
                return self.api_browse_search()
            if path == "/api/browse/pick":
                return self.api_browse_pick()
            if path == "/api/file":
                return self.api_file()
            if path == "/api/thumb":
                return self.api_thumb_get()
            if path == "/api/assets":
                return self.api_assets()
            if path == "/api/asset":
                return self.api_asset()
            if path == "/api/docs":
                return self.api_docs()
            if path == "/api/doc":
                return self.api_doc()
            if path == "/api/doc/by-key":
                return self.api_doc_by_key()
            if path == "/api/doc/prompts":
                return self.api_doc_prompts_get()
            if path == "/api/job":
                return self.api_job_status()
            if path in ("/api/engines",):
                return self.api_engines()
            if path == "/api/prompts":
                return self.api_prompts_get()
            if path == "/api/prompt/suggest":
                return self.api_prompt_suggest()
            if path == "/api/config":
                return self.api_config()
            if path == "/media/page":
                return self.media_page()
            if path == "/media/sheet":
                return self.media_sheet()
            if path == "/media/partsheet":
                return self.media_partsheet()
            if path == "/media/part":
                return self.media_part()
            if path == "/media/assetthumb":
                return self.media_assetthumb()
            if path == "/media/out":
                return self.media_out()
            if path == "/media/region":
                return self.media_region()
            if path == "/media/thumb":
                return self.media_thumb()
            if path == "/api/rig":
                return self.api_rig()
            if path in ("/api/doc/export", "/api/docs/export"):
                return self.api_doc_export()
            if path == "/api/library":
                return self.api_library()
            if path == "/api/library/item":
                return self.api_library_item()
            if path == "/api/library/export":
                return self.api_library_export()
            if path == "/media/libthumb":
                return self.media_libthumb()
            if path == "/media/doccover":
                return self.media_doccover()
            if path.startswith("/rig/"):
                return self.rig_file(path)
            return self.serve_static(path)
        except Exception:
            traceback.print_exc()
            return self._err("服务器内部错误", 500)

    # ---------------- POST ----------------
    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            body = {}
        try:
            if parsed.path == "/api/job":
                return self.api_job_create(body)
            if parsed.path == "/api/job/cancel":
                return self.api_job_cancel(body)
            if parsed.path == "/api/doc/open":
                return self.api_doc_open(body)
            if parsed.path == "/api/doc/create":
                return self.api_doc_create(body)
            if parsed.path == "/api/doc/rename":
                return self.api_doc_rename(body)
            if parsed.path == "/api/doc/delete":
                return self.api_doc_delete(body)
            if parsed.path == "/api/doc/reveal":
                return self.api_doc_reveal(body)
            if parsed.path == "/api/doc/prompts":
                return self.api_doc_prompts_save(body)
            if parsed.path == "/api/doc/version/rename":
                return self.api_version_rename(body)
            if parsed.path == "/api/doc/version/delete":
                return self.api_version_delete(body)
            if parsed.path == "/api/prompts":
                return self.api_prompts_save(body)
            if parsed.path == "/api/prompt/preview":
                return self.api_prompt_preview(body)
            if parsed.path == "/api/asset/reveal":
                return self.api_asset_reveal(body)
            if parsed.path == "/api/reveal":
                return self.api_reveal(body)
            if parsed.path == "/api/mounts/add":
                return self.api_mount_add(body)
            if parsed.path == "/api/mounts/remove":
                return self.api_mount_remove(body)
            if parsed.path == "/api/thumb":
                return self.api_thumb_save(body)
            if parsed.path == "/api/refresh":
                items = refresh_assets()
                return self._json({"ok": True, "count": len(items)})
            if parsed.path == "/api/comfy/test":
                return self.api_comfy_test(body)
            if parsed.path == "/api/library/rename":
                return self.api_library_rename(body)
            if parsed.path == "/api/library/delete":
                return self.api_library_delete(body)
            if parsed.path == "/api/library/reveal":
                return self.api_library_reveal(body)
            if parsed.path == "/api/settings":
                return self.api_settings(body)
            if parsed.path == "/api/gemini/test":
                return self.api_gemini_test(body)
            return self._err("未知接口", 404)
        except Exception as e:
            traceback.print_exc()
            return self._err(str(e), 500)

    # ---------------- 静态 ----------------
    def serve_static(self, path: str):
        if path in ("", "/"):
            path = "/index.html"
        safe = posixpath.normpath(path).lstrip("/")
        target = (WEB_DIR / safe).resolve()
        if not str(target).startswith(str(WEB_DIR.resolve())) or not target.exists():
            return self._send(404, b"Not Found", "text/plain; charset=utf-8")
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        self._send(200, target.read_bytes(), ctype, cache="no-cache")

    # ================================================================
    # 浏览版面
    # ================================================================

    def api_state(self):
        ms = mounts()
        items = browse.scan_all(ms)
        all_docs = [d for d in STORE.all() if (d.get("versions") or [])]
        return self._json({
            "ok": True,
            "mounts": [{"id": m["id"], "name": m["name"], "path": m["path"], "main": m["main"]} for m in ms],
            "assetCount": len(items),
            "docCount": len(all_docs),
            "libraryPath": str(LIB_DIR),
            "root": ms[0]["path"] if ms else "",
        })

    def api_browse(self):
        ms = mounts()
        files = browse.scan_all(ms)
        docs_by_key = {}
        for d in STORE.all():
            key = (d.get("source") or {}).get("key")
            if key:
                docs_by_key[key] = {
                    "id": d["id"],
                    "name": d.get("name") or "",
                    "versionCount": len(d.get("versions") or []),
                }
        for f in files:
            f["doc"] = docs_by_key.get(f.get("key"))
        return self._json({
            "ok": True,
            "mounts": browse.dirs_of(ms),
            "files": files,
            "count": len(files),
        })

    def api_browse_search(self):
        q = self._query().get("q", "")
        items = browse.search(mounts(), q)
        return self._json({"ok": True, "files": items, "count": len(items)})

    def api_browse_pick(self):
        q = self._query()
        try:
            data = browse.pick_dir(q.get("path", ""))
        except FileNotFoundError:
            return self._err("目录不存在", 404)
        except PermissionError:
            return self._err("没有权限读取这个目录", 403)
        return self._json({"ok": True, **data})

    def api_file(self):
        q = self._query()
        p = q.get("p", "")
        if not p:
            return self._err("缺少路径")
        if not browse.allowed_file(p, mounts(), [str(WORK_DIR)]):
            return self._err("路径不在已挂载的文件夹里", 403)
        target = Path(p)
        if not target.exists() or not target.is_file():
            return self._err("文件不存在", 404)
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/json", "application/javascript"):
            ctype += "; charset=utf-8"
        self._send(200, target.read_bytes(), ctype, cache="max-age=300")

    def api_thumb_get(self):
        q = self._query()
        p = browse.thumb_path(q.get("id", ""))
        if p is None or not p.exists():
            return self._err("缩略图还没生成", 404)
        self._send(200, p.read_bytes(), "image/png", cache="max-age=86400")

    def api_thumb_save(self, body: dict):
        tid = str(body.get("id") or "")
        data_url = body.get("dataUrl") or ""
        if not browse.save_thumb(tid, data_url):
            return self._err("缩略图保存失败")
        return self._json({"ok": True})

    def api_mount_add(self, body: dict):
        p = str(body.get("path") or "").strip()
        if not p or not os.path.isdir(p):
            return self._err("文件夹不存在")
        ms = mounts()
        for m in ms:
            if os.path.normcase(os.path.abspath(m["path"])) == os.path.normcase(os.path.abspath(p)):
                return self._json({"ok": True, "mounts": ms, "existed": True})
        name = os.path.basename(p.rstrip("\\/")) or p
        mid = "m" + uuid.uuid5(uuid.NAMESPACE_URL, "mount:" + os.path.abspath(p)).hex[:8]
        ms.append({"id": mid, "name": name, "path": os.path.abspath(p), "main": False})
        CONFIG["mounts"] = ms
        CONFIG_PATH.write_text(json.dumps(CONFIG, ensure_ascii=False, indent=2), encoding="utf-8")
        refresh_assets()
        return self._json({"ok": True, "mounts": ms})

    def api_mount_remove(self, body: dict):
        mid = str(body.get("id") or "")
        ms = mounts()
        target = next((m for m in ms if m["id"] == mid), None)
        if target is None:
            return self._err("挂载不存在", 404)
        if target.get("main"):
            return self._err("主素材文件夹不能移除")
        ms = [m for m in ms if m["id"] != mid]
        CONFIG["mounts"] = ms
        CONFIG_PATH.write_text(json.dumps(CONFIG, ensure_ascii=False, indent=2), encoding="utf-8")
        refresh_assets()
        return self._json({"ok": True, "mounts": ms})

    def api_reveal(self, body: dict):
        p = str(body.get("path") or "")
        if not p or not browse.allowed_file(p if os.path.isdir(p) else os.path.dirname(p),
                                           mounts(), [str(WORK_DIR)]):
            return self._err("路径不在允许范围", 403)
        try:
            os.startfile(p)
        except Exception as e:
            return self._err(f"打开失败：{e}")
        return self._json({"ok": True})

    # ================================================================
    # 文件库
    # ================================================================

    def _doc_live_versions(self, doc: dict) -> list[dict]:
        out = []
        for v in doc.get("versions") or []:
            pv = STORE.version_public(doc["id"], v)
            job = JOBS.get(v.get("id"))
            if job is not None and job.status in ("running", "pending"):
                pv["status"] = job.status
                pv["progress"] = {"done": job.done, "total": job.total, "phase": job.phase}
            out.append(pv)
        out.sort(key=lambda x: str(x.get("id") or ""), reverse=True)
        return out

    def api_docs(self):
        items = []
        for doc in STORE.all():
            pub = STORE.public(doc)
            # 只列工具真正生成过成品的换装文件；空壳文件（打开但没保存）不出现
            if not pub["versionCount"]:
                jobs = [j for j in JOBS.values() if getattr(j, "doc_id", "") == doc["id"]
                        and j.status in ("running", "pending")]
                if not jobs:
                    continue
                pub["versions"] = [{
                    "id": j.id, "name": f"{doc.get('name') or '换装'}（处理中）",
                    "status": j.status, "created": j.started or time.time(),
                    "engine": j.engine, "processed": j.done, "totalRegions": j.total,
                    "progress": {"done": j.done, "total": j.total, "phase": j.phase},
                    "urls": {},
                } for j in jobs]
                pub["versionCount"] = len(pub["versions"])
            pub["versions"] = self._doc_live_versions(doc) or pub["versions"]
            pub["cover"] = pub["versions"][0]["urls"].get("cover") if pub["versions"] else ""
            items.append(pub)
        items.sort(key=lambda x: float(x.get("updated") or 0), reverse=True)
        return self._json({"ok": True, "count": len(items), "items": items})

    def api_doc(self):
        q = self._query()
        doc = STORE.load(q.get("id", ""))
        if doc is None:
            return self._err("换装文件不存在", 404)
        pub = STORE.public(doc)
        pub["versions"] = self._doc_live_versions(doc)
        pub["sourceFull"] = doc.get("source") or {}
        return self._json({"ok": True, "doc": pub})

    def api_doc_by_key(self):
        key = self._query().get("key", "")
        doc = STORE.find_by_key(key)
        if doc is None:
            return self._json({"ok": True, "exists": False, "doc": None})
        pub = STORE.public(doc)
        pub["versions"] = self._doc_live_versions(doc)
        return self._json({"ok": True, "exists": True, "doc": pub})

    def api_doc_open(self, body: dict):
        key = str(body.get("key") or "")
        asset = ASSETS.get(key)
        if asset is None:
            refresh_assets()
            asset = ASSETS.get(key)
        if asset is None:
            return self._err("资产不存在：" + key, 404)
        doc = STORE.find_by_key(key)
        newly = doc is None
        if doc is None:
            doc = STORE.create(_asset_meta(asset))
        else:
            doc = STORE.rebind_source(doc, asset)
            STORE.save(doc)
        pub = STORE.public(doc)
        pub["versions"] = self._doc_live_versions(doc)
        pub["sourceFull"] = doc.get("source") or {}
        return self._json({"ok": True, "doc": pub, "created": newly})

    def api_doc_create(self, body: dict):
        return self.api_doc_open(body)

    def api_doc_rename(self, body: dict):
        doc_id = str(body.get("id") or "")
        name = str(body.get("name") or "").strip()
        if not doc_id or not name:
            return self._err("缺少参数")
        try:
            doc = STORE.rename(doc_id, name, body.get("note"))
        except FileNotFoundError:
            return self._err("换装文件不存在", 404)
        return self._json({"ok": True, "doc": STORE.public(doc)})

    def api_doc_delete(self, body: dict):
        doc_id = str(body.get("id") or "")
        running = [j for j in JOBS.values() if getattr(j, "doc_id", "") == doc_id
                   and j.status in ("running", "pending")]
        if running:
            return self._err("这个换装文件还有任务在跑，请先取消")
        try:
            STORE.delete(doc_id)
        except FileNotFoundError:
            return self._err("换装文件不存在", 404)
        return self._json({"ok": True})

    def api_doc_reveal(self, body: dict):
        doc_id = str(body.get("id") or "")
        try:
            d = STORE.doc_dir(doc_id)
        except ValueError:
            return self._err("非法换装文件号", 400)
        if not d.exists():
            return self._err("目录不存在", 404)
        try:
            os.startfile(str(d))
        except Exception as e:
            return self._err(f"打开失败：{e}")
        return self._json({"ok": True})

    def api_doc_prompts_get(self):
        q = self._query()
        doc_id = q.get("id", "")
        vid = q.get("v", "")
        doc = STORE.load(doc_id)
        if doc is None:
            return self._err("换装文件不存在", 404)
        if vid:
            meta = STORE.version_meta(doc_id, vid)
            if meta is None:
                return self._err("成品不存在", 404)
            work = meta.get("work") or {}
            prompts = work.get("edit_prompts") if "edit_prompts" in work else work.get("region_prompts") or {}
            return self._json({
                "ok": True, "doc": doc_id, "version": vid,
                "prompts": _clean_prompts(prompts),
                "committed": _clean_prompts(work.get("region_prompts") or {}),
            })
        return self._json({"ok": True, "doc": doc_id,
                           "prompts": _clean_prompts(doc.get("draft_prompts") or {})})

    def api_doc_prompts_save(self, body: dict):
        doc_id = str(body.get("id") or "")
        vid = str(body.get("v") or "")
        prompts = _clean_prompts(body.get("prompts") or {})
        doc = STORE.load(doc_id)
        if doc is None:
            return self._err("换装文件不存在", 404)
        if vid:
            meta = STORE.version_meta(doc_id, vid)
            if meta is None:
                return self._err("成品不存在", 404)
            meta.setdefault("work", {})["edit_prompts"] = prompts
            library.save_meta(str(STORE.versions_dir(doc_id)), vid, meta)
            return self._json({"ok": True, "count": len(prompts)})
        doc["draft_prompts"] = prompts
        STORE.save(doc)
        return self._json({"ok": True, "count": len(prompts)})

    def api_version_rename(self, body: dict):
        doc_id = str(body.get("doc") or "")
        vid = str(body.get("v") or "")
        name = str(body.get("name") or "").strip()
        if not (doc_id and vid and name):
            return self._err("缺少参数")
        try:
            doc = STORE.set_version_name(doc_id, vid, name)
        except FileNotFoundError:
            return self._err("成品不存在", 404)
        return self._json({"ok": True, "doc": STORE.public(doc)})

    def api_version_delete(self, body: dict):
        doc_id = str(body.get("doc") or "")
        vid = str(body.get("v") or "")
        job = JOBS.get(vid)
        if job is not None and job.status == "running":
            return self._err("任务仍在运行，请先取消")
        try:
            doc = STORE.remove_version(doc_id, vid)
        except FileNotFoundError:
            return self._err("成品不存在", 404)
        JOBS.pop(vid, None)
        return self._json({"ok": True, "doc": STORE.public(doc)})

    def api_doc_export(self):
        q = self._query()
        doc_id = q.get("doc", "")
        vid = q.get("v", "")
        meta = STORE.version_meta(doc_id, vid)
        if meta is None:
            return self._err("成品不存在", 404)
        tmp = STORE.version_dir(doc_id, vid) / "_export.zip"
        try:
            STORE.export_zip(doc_id, vid, str(tmp))
        except Exception as e:
            return self._err(f"打包失败：{e}", 500)
        data = tmp.read_bytes()
        filename = library.safe_name(meta.get("display_name") or vid) + ".zip"
        self._send_download(data, filename)

    # ================================================================
    # 旧接口兼容（单成品维度）
    # ================================================================

    def _lib_public(self, meta: dict, doc_id: str = "", vid: str = "") -> dict:
        src = meta.get("source") or {}
        work = meta.get("work") or {}
        return {
            "id": vid or meta.get("id"),
            "docId": doc_id,
            "displayName": meta.get("display_name") or meta.get("id"),
            "note": meta.get("note", ""),
            "status": meta.get("status", "done"),
            "source": {
                "key": src.get("key"), "group": src.get("group"), "name": src.get("name"),
                "atlas": src.get("atlas"), "skel": src.get("skel"), "json": src.get("json"),
                "spineVersion": src.get("spine_version"), "canvas": src.get("canvas"),
            },
            "work": {
                "engine": work.get("engine"), "preset": work.get("preset"),
                "style": work.get("style"), "processed": work.get("processed"),
                "totalRegions": work.get("total_regions"), "seconds": work.get("seconds"),
                "finishedAt": work.get("finished_at"), "skinLabel": work.get("skin_label"),
            },
            "urls": {
                "thumb": f"/media/libthumb?id={vid or meta.get('id')}",
                "compare": f"/media/out?job={vid}&f=compare.png",
                "preview": f"/media/out?job={vid}&f=preview.png",
                "texture": f"/media/out?job={vid}&f=texture.png",
                "atlas": f"/media/out?job={vid}&f=atlas.atlas",
                "anim": f"compare.html?job={vid}",
                "zip": f"/api/library/export?id={vid}",
            },
        }

    def api_library(self):
        index = _version_index()
        items = []
        for vid, (doc_id, vdir, ver) in index.items():
            meta = library.load_meta(str(STORE.versions_dir(doc_id)), vid)
            if meta:
                items.append(self._lib_public(meta, doc_id, vid))
        return self._json({"ok": True, "count": len(items), "items": items})

    def api_library_item(self):
        q = self._query()
        vid = q.get("id", "")
        hit = _version_index().get(vid)
        if not hit:
            return self._err("成品不存在", 404)
        doc_id = hit[0]
        meta = library.load_meta(str(STORE.versions_dir(doc_id)), vid)
        if meta is None:
            return self._err("成品不存在", 404)
        payload = self._lib_public(meta, doc_id, vid)
        payload["regionNames"] = (meta.get("work") or {}).get("region_names") or []
        payload["sourceFull"] = meta.get("source") or {}
        payload["workFull"] = meta.get("work") or {}
        return self._json({"ok": True, "item": payload})

    def api_library_export(self):
        q = self._query()
        vid = q.get("id", "")
        hit = _version_index().get(vid)
        if not hit:
            return self._err("成品不存在", 404)
        doc_id = hit[0]
        meta = library.load_meta(str(STORE.versions_dir(doc_id)), vid)
        if meta is None:
            return self._err("成品不存在", 404)
        tmp = STORE.version_dir(doc_id, vid) / "_export.zip"
        try:
            STORE.export_zip(doc_id, vid, str(tmp))
        except Exception as e:
            return self._err(f"打包失败：{e}", 500)
        data = tmp.read_bytes()
        filename = library.safe_name(meta.get("display_name") or vid) + ".zip"
        self._send_download(data, filename)

    def api_library_rename(self, body: dict):
        vid = str(body.get("id") or "")
        hit = _version_index().get(vid)
        if not hit:
            return self._err("成品不存在", 404)
        name = str(body.get("displayName") or body.get("name") or "").strip()
        if not name:
            return self._err("缺少名称")
        doc = STORE.set_version_name(hit[0], vid, name)
        return self._json({"ok": True, "doc": STORE.public(doc)})

    def api_library_delete(self, body: dict):
        vid = str(body.get("id") or "")
        hit = _version_index().get(vid)
        if not hit:
            return self._err("成品不存在", 404)
        doc = STORE.remove_version(hit[0], vid)
        return self._json({"ok": True, "doc": STORE.public(doc)})

    def api_library_reveal(self, body: dict):
        vid = str(body.get("id") or "")
        hit = _version_index().get(vid)
        if not hit:
            return self._err("成品不存在", 404)
        try:
            os.startfile(str(hit[1]))
        except Exception as e:
            return self._err(f"打开失败：{e}")
        return self._json({"ok": True})

    # ================================================================
    # 资产 / 部件
    # ================================================================

    def api_assets(self):
        items = refresh_assets()
        counts: dict[str, int] = {}
        for doc in STORE.all():
            key = (doc.get("source") or {}).get("key")
            if key:
                counts[key] = len(doc.get("versions") or [])
        groups: dict[str, list] = {}
        for a in items:
            pub = a.public()
            pub["products"] = counts.get(a.key, 0)
            pub["thumb"] = "/media/assetthumb?key=" + urllib.parse.quote(a.key)
            groups.setdefault(a.group or "其他", []).append(pub)
        return self._json({
            "ok": True, "root": CONFIG["spine_root"], "count": len(items),
            "groups": [{"name": k, "items": v} for k, v in groups.items()],
        })

    def api_asset(self):
        q = self._query()
        key = q.get("key", "")
        asset = ASSETS.get(key)
        if asset is None:
            refresh_assets()
            asset = ASSETS.get(key)
        if asset is None:
            doc = STORE.find_by_key(key)
            if doc:
                asset = _asset_from_source(doc.get("source") or {})
        if asset is None:
            return self._err("资产不存在: " + key, 404)
        if key not in ASSET_PAYLOADS:
            cache_dir = CACHE_DIR / uuid.uuid5(uuid.NAMESPACE_URL, key).hex[:16]
            ASSET_PAYLOADS[key] = pipeline.build_region_payload(asset, str(cache_dir))
        return self._json({"ok": True, **ASSET_PAYLOADS[key]})

    def api_asset_reveal(self, body: dict):
        key = str(body.get("key") or "")
        asset = ASSETS.get(key)
        if asset is None:
            return self._err("资产不存在", 404)
        try:
            os.startfile(os.path.dirname(asset.atlas_path))
        except Exception as e:
            return self._err(f"打开失败：{e}")
        return self._json({"ok": True})

    # ================================================================
    # 图像
    # ================================================================

    def media_page(self):
        q = self._query()
        asset = ASSETS.get(q.get("key", ""))
        if asset is None:
            return self._err("资产不存在", 404)
        data = Path(asset.png_paths[0]).read_bytes()
        self._send(200, data, "image/png", cache="max-age=3600")

    def media_sheet(self):
        q = self._query()
        key = q.get("key", "")
        cache_dir = CACHE_DIR / uuid.uuid5(uuid.NAMESPACE_URL, key).hex[:16]
        target = cache_dir / "sheet.png"
        if not target.exists():
            asset = ASSETS.get(key)
            if asset is None:
                return self._err("资产不存在", 404)
            if key not in ASSET_PAYLOADS:
                ASSET_PAYLOADS[key] = pipeline.build_region_payload(asset, str(cache_dir))
        self._send(200, target.read_bytes(), "image/png", cache="max-age=600")

    def media_partsheet(self):
        q = self._query()
        jid = q.get("job", "")
        key = q.get("key", "")
        asset = None
        texture = ""
        target = None
        if jid:
            rig = load_rig(jid)
            if rig is None:
                return self._err("成品不存在", 404)
            asset = rig.asset
            if rig.out_dir and os.path.exists(os.path.join(rig.out_dir, "texture.png")):
                texture = os.path.join(rig.out_dir, "texture.png")
                target = Path(rig.out_dir) / "newsheet.png"
            else:
                texture = asset.png_paths[0]
                target = CACHE_DIR / _key_digest(asset.key) / "sheet_clean.png"
        else:
            asset = ASSETS.get(key)
            if asset is None:
                return self._err("资产不存在", 404)
            texture = asset.png_paths[0]
            target = CACHE_DIR / _key_digest(asset.key) / "sheet_clean.png"
        if not target.exists():
            try:
                pipeline.build_thumb_sheet(asset, texture, str(target))
            except Exception as e:
                return self._err(f"生成部件总览失败：{e}", 500)
        self._send(200, target.read_bytes(), "image/png", cache="no-cache")

    def media_part(self):
        q = self._query()
        jid = q.get("job", "")
        key = q.get("key", "")
        variant = q.get("v", "orig")
        try:
            idx = int(q.get("i", "0"))
        except ValueError:
            return self._err("索引非法", 400)
        try:
            size = max(64, min(1024, int(q.get("size", "512"))))
        except ValueError:
            size = 512

        rig = load_rig(jid) if jid else None
        asset = rig.asset if rig is not None else None
        if asset is None:
            asset = ASSETS.get(key)
            if asset is None:
                refresh_assets()
                asset = ASSETS.get(key)
        if asset is None:
            return self._err("资产不存在", 404)

        img_path = asset.png_paths[0]
        if variant == "new":
            if rig is None or not rig.out_dir:
                return self._err("没有换装成品", 404)
            img_path = os.path.join(rig.out_dir, "texture.png")
            if not os.path.exists(img_path):
                return self._err("换装贴图尚未生成", 404)
            cache = Path(rig.out_dir) / f"part_{idx}_{size}.png"
        else:
            cache = CACHE_DIR / _key_digest(asset.key) / f"part_{idx}_{size}.png"

        if not cache.exists():
            from core.atlas_io import load_atlas
            atlas = load_atlas(asset.atlas_path)
            page = atlas.pages[0]
            if idx < 0 or idx >= len(page.regions):
                return self._err("索引越界", 404)
            img = imaging.load_rgba(img_path)
            tile, _ = imaging.crop_region(img, page.regions[idx], pad=0)
            scale = max(1, min(6, size // max(tile.width, tile.height, 1)))
            if scale > 1:
                tile = tile.resize((tile.width * scale, tile.height * scale), Image.LANCZOS)
            cache.parent.mkdir(parents=True, exist_ok=True)
            tmp = str(cache) + ".tmp.png"
            tile.save(tmp)
            os.replace(tmp, str(cache))
        self._send(200, cache.read_bytes(), "image/png", cache="no-cache")

    def media_assetthumb(self):
        q = self._query()
        key = q.get("key", "")
        asset = ASSETS.get(key)
        if asset is None:
            refresh_assets()
            asset = ASSETS.get(key)
        if asset is None:
            return self._err("资产不存在", 404)
        cache_dir = CACHE_DIR / _key_digest(key)
        cover = cache_dir / "cover.png"
        if cover.exists():
            return self._send(200, cover.read_bytes(), "image/png", cache="max-age=86400")
        target = cache_dir / "assetthumb.png"
        if not target.exists():
            try:
                pipeline.build_asset_thumb(asset, str(target))
            except Exception as e:
                return self._err(f"生成资产封面失败：{e}", 500)
        self._send(200, target.read_bytes(), "image/png", cache="max-age=86400")

    def media_thumb(self):
        q = self._query()
        key = q.get("key", "")
        idx = int(q.get("i", "0"))
        asset = ASSETS.get(key)
        if asset is None:
            return self._err("资产不存在", 404)
        cache_dir = CACHE_DIR / uuid.uuid5(uuid.NAMESPACE_URL, key).hex[:16]
        cache_dir.mkdir(parents=True, exist_ok=True)
        target = cache_dir / f"t_{idx}.png"
        if not target.exists():
            from core.atlas_io import load_atlas
            atlas = load_atlas(asset.atlas_path)
            page = atlas.pages[0]
            if idx < 0 or idx >= len(page.regions):
                return self._err("索引越界", 404)
            img = imaging.load_rgba(asset.png_paths[0])
            tile, _ = imaging.crop_region(img, page.regions[idx], pad=0)
            imaging.make_thumb(tile, pipeline.THUMB).save(target)
        self._send(200, target.read_bytes(), "image/png", cache="max-age=86400")

    def media_region(self):
        q = self._query()
        key = q.get("key", "")
        idx = int(q.get("i", "0"))
        asset = ASSETS.get(key)
        if asset is None:
            return self._err("资产不存在", 404)
        from core.atlas_io import load_atlas
        atlas = load_atlas(asset.atlas_path)
        page = atlas.pages[0]
        if idx < 0 or idx >= len(page.regions):
            return self._err("索引越界", 404)
        img = imaging.load_rgba(asset.png_paths[0])
        tile, _ = imaging.crop_region(img, page.regions[idx], pad=0)
        from io import BytesIO
        buf = BytesIO()
        scale = max(1, min(6, 512 // max(tile.width, tile.height, 1)))
        tile = tile.resize((tile.width * scale, tile.height * scale), 0)
        tile.save(buf, format="PNG")
        self._send(200, buf.getvalue(), "image/png", cache="max-age=600")

    def media_out(self):
        q = self._query()
        jid = q.get("job", "")
        name = q.get("f", "texture.png")
        if not re.fullmatch(r"[0-9A-Za-z_]+", jid or ""):
            return self._err("非法成品号", 400)
        allowed = ("texture.png", "atlas.atlas", "compare.png", "preview.png", "meta.json",
                   "thumb.png", "cover.png", "newsheet.png")
        if name not in allowed:
            return self._err("非法文件", 400)
        vdir = version_dir(jid)
        job = JOBS.get(jid)
        out_dir = Path(job.out_dir) if job is not None else vdir
        if out_dir is None:
            return self._err("成品不存在", 404)
        target = out_dir / name
        if not target.exists() and name == "cover.png":
            # 老成品迁移过来时没有 cover.png，现场从 compare/texture 缩一张
            hit = _version_index().get(jid)
            if hit:
                made = STORE.ensure_cover(hit[0], jid)
                if made:
                    target = Path(made)
        if not target.exists():
            return self._err("文件未生成", 404)
        ctype = "image/png" if name.endswith(".png") else "text/plain; charset=utf-8"
        if name.endswith(".json"):
            ctype = "application/json; charset=utf-8"
        self._send(200, target.read_bytes(), ctype, cache="no-cache")

    def media_libthumb(self):
        q = self._query()
        vid = q.get("id", "")
        hit = _version_index().get(vid)
        if not hit:
            return self._err("成品不存在", 404)
        path = library.ensure_thumb(str(STORE.versions_dir(hit[0])), vid)
        if not path:
            return self._err("缩略图不存在", 404)
        self._send(200, Path(path).read_bytes(), "image/png", cache="max-age=300")

    def media_doccover(self):
        q = self._query()
        doc_id = q.get("doc") or q.get("id") or ""
        vid = q.get("v", "")
        if not doc_id or not vid:
            return self._err("缺少参数", 400)
        path = STORE.ensure_cover(doc_id, vid)
        if not path:
            path = library.ensure_thumb(str(STORE.versions_dir(doc_id)), vid, size=480)
        if not path:
            return self._err("封面不存在", 404)
        self._send(200, Path(path).read_bytes(), "image/png", cache="max-age=300")

    def _send_download(self, data: bytes, filename: str):
        self._send(200, data, "application/zip", cache="no-store", extra={
            "Content-Disposition": "attachment; filename*=UTF-8''" + urllib.parse.quote(filename),
        })

    # ================================================================
    # 任务
    # ================================================================

    def api_job_create(self, body: dict):
        global CURRENT_JOB
        with STATE_LOCK:
            if CURRENT_JOB and JOBS.get(CURRENT_JOB) and JOBS[CURRENT_JOB].status == "running":
                return self._err("已有任务在运行，请等待完成或先取消", 409)

            key = body.get("key", "")
            doc_id = str(body.get("docId") or "").strip()
            version_id = str(body.get("versionId") or "").strip()

            asset = ASSETS.get(key)
            if asset is None:
                refresh_assets()
                asset = ASSETS.get(key)
            doc = None
            if doc_id:
                doc = STORE.load(doc_id)
                if doc is None:
                    return self._err("换装文件不存在", 404)
            elif key:
                doc = STORE.find_by_key(key)
            if asset is None and doc is not None:
                asset = _asset_from_source(doc.get("source") or {})
            if asset is None:
                return self._err("资产不存在", 404)
            if doc is None:
                doc = STORE.create(_asset_meta(asset))
                doc_id = doc["id"]
            else:
                doc_id = doc["id"]

            indexes = body.get("regions") or []
            indexes = [int(i) for i in indexes if str(i).lstrip("-").isdigit()]
            if not indexes:
                return self._err("没有选中任何区域")

            engine = body.get("engine", "mock")
            edit_meta = None
            if version_id:
                if not re.fullmatch(r"[0-9A-Za-z_]+", version_id):
                    return self._err("非法成品号", 400)
                edit_meta = STORE.version_meta(doc_id, version_id)
                if edit_meta is None:
                    return self._err("要编辑的成品不存在", 404)
                job_id = version_id
                out_dir = str(STORE.version_dir(doc_id, version_id))
            else:
                job_id = STORE.new_version_id()
                out_dir = str(STORE.version_dir(doc_id, job_id))

            region_prompts = _clean_prompts(body.get("regionPrompts") or {})
            if region_prompts:
                doc["draft_prompts"] = region_prompts
            doc["defaults"] = {"style": body.get("style", ""), "preset": body.get("preset", "")}
            STORE.save(doc)

            job = pipeline.Job(
                id=job_id,
                asset=asset,
                region_indexes=indexes,
                engine=engine,
                preset=body.get("preset", "暗黑金属"),
                style=body.get("style", ""),
                pad=int(body.get("pad", 0)),
                keep_alpha=bool(body.get("keepAlpha", True)),
                out_dir=out_dir,
                part_prompts=body.get("partPrompts") or {},
                region_prompts=region_prompts,
                edit_id=version_id,
                color_lock=bool(body.get("colorLock", False)),
                doc_id=doc_id,
                version_id=job_id,
            )
            job.on_done = lambda meta: STORE.upsert_version(doc_id, job_id, meta)
            JOBS[job_id] = job
            CURRENT_JOB = job_id

        client = None
        if engine == "comfy":
            client = ComfyEngine(
                base_url=CONFIG["comfy_url"], workflow_path=CONFIG["comfy_workflow"],
                output_node=CONFIG["comfy_output_node"] or None,
                max_side=int(CONFIG.get("comfy_max_side", 1024)),
            )
        elif engine == "gemini":
            client = GeminiEngine(
                api_key=CONFIG.get("gemini_api_key") or "",
                model=CONFIG.get("gemini_model") or GEMINI_MODEL,
                base_url=CONFIG.get("gemini_base") or GEMINI_BASE,
                max_side=int(CONFIG.get("gemini_max_side", 1024)),
            )

        threading.Thread(target=pipeline.run_job, args=(job, client), daemon=True).start()
        return self._json({"ok": True, "job": job.public(), "docId": doc_id})

    def api_job_status(self):
        q = self._query()
        job = JOBS.get(q.get("id", ""))
        if job is None:
            return self._err("任务不存在", 404)
        return self._json({"ok": True, "job": job.public(), "docId": job.doc_id})

    def api_job_cancel(self, body: dict):
        job = JOBS.get(body.get("id", ""))
        if job is None:
            return self._err("任务不存在", 404)
        job.status = "cancelled"
        return self._json({"ok": True})

    # ================================================================
    # 引擎 / 设置
    # ================================================================

    def api_engines(self):
        comfy = ComfyEngine(base_url=CONFIG["comfy_url"], workflow_path=CONFIG["comfy_workflow"],
                            output_node=CONFIG["comfy_output_node"] or None)
        ok, msg = comfy.available()
        wf_ok, wf_msg = comfy.workflow_ready()
        gem = GeminiEngine(api_key=CONFIG.get("gemini_api_key") or "",
                           model=CONFIG.get("gemini_model") or GEMINI_MODEL,
                           base_url=CONFIG.get("gemini_base") or GEMINI_BASE)
        g_ok, g_msg = gem.available()
        return self._json({
            "ok": True,
            "mock": {"available": True, "label": "本地材质引擎（非 AI）"},
            "comfy": {"available": ok, "message": msg, "workflow": wf_ok,
                      "workflowMessage": wf_msg, "url": CONFIG["comfy_url"]},
            "gemini": {"available": g_ok, "message": g_msg, "model": gem.model,
                       "configured": bool(CONFIG.get("gemini_api_key"))},
        })

    def _gemini_public(self) -> dict:
        key = (CONFIG.get("gemini_api_key") or "").strip()
        if not key:
            masked = ""
        elif len(key) > 10:
            masked = key[:6] + "…" + key[-4:]
        else:
            masked = "已配置"
        return {"configured": bool(key), "masked": masked,
                "model": CONFIG.get("gemini_model") or GEMINI_MODEL,
                "models": [{"id": m, "label": l} for m, l in GEMINI_MODELS]}

    def api_config(self):
        safe = {k: v for k, v in CONFIG.items() if k != "gemini_api_key"}
        safe["mounts"] = mounts()
        return self._json({"ok": True, "config": safe, "gemini": self._gemini_public(),
                           "presets": preset_names(), "styles": STYLE_PRESETS})

    def api_settings(self, body: dict):
        changed = False
        for key, cfg_key in (("geminiApiKey", "gemini_api_key"), ("geminiModel", "gemini_model"),
                             ("geminiBase", "gemini_base"), ("comfyUrl", "comfy_url"),
                             ("activeEngine", "active_engine")):
            if key in body:
                CONFIG[cfg_key] = str(body.get(key) or "")
                changed = True
        if "comfyMaxSide" in body:
            try:
                CONFIG["comfy_max_side"] = max(256, min(2048, int(body.get("comfyMaxSide"))))
                changed = True
            except (TypeError, ValueError):
                pass
        if changed:
            CONFIG_PATH.write_text(json.dumps(CONFIG, ensure_ascii=False, indent=2), encoding="utf-8")
        return self._json({"ok": True, "gemini": self._gemini_public(),
                           "activeEngine": CONFIG.get("active_engine") or "",
                           "comfyUrl": CONFIG.get("comfy_url")})

    def api_comfy_test(self, body: dict):
        comfy = ComfyEngine(base_url=body.get("url") or CONFIG["comfy_url"],
                            workflow_path=CONFIG["comfy_workflow"],
                            output_node=CONFIG["comfy_output_node"] or None)
        ok, msg = comfy.available()
        return self._json({"ok": ok, "message": msg})

    def api_gemini_test(self, body: dict):
        eng = GeminiEngine(api_key=body.get("apiKey") or CONFIG.get("gemini_api_key") or "",
                           model=body.get("model") or CONFIG.get("gemini_model") or GEMINI_MODEL,
                           base_url=CONFIG.get("gemini_base") or GEMINI_BASE, max_side=1024)
        ok, msg = eng.test()
        return self._json({"ok": True, "passed": ok, "message": msg})

    # ---------------- 逐部件提示词（旧） ----------------

    def api_prompts_get(self):
        q = self._query()
        jid = str(q.get("job") or "").strip()
        if jid:
            hit = _version_index().get(jid)
            if not hit:
                return self._err("成品不存在", 404)
            meta = library.load_meta(str(STORE.versions_dir(hit[0])), jid)
            if meta is None:
                return self._err("成品不存在", 404)
            work = meta.get("work") or {}
            prompts = work.get("edit_prompts") if "edit_prompts" in work else work.get("region_prompts") or {}
            return self._json({"ok": True, "job": jid, "prompts": _clean_prompts(prompts),
                               "committed": _clean_prompts(work.get("region_prompts") or {})})
        key = q.get("key", "")
        if not key:
            return self._err("缺少 key")
        return self._json({"ok": True, "key": key, "prompts": load_prompts(key)})

    def api_prompts_save(self, body: dict):
        jid = str(body.get("job") or "").strip()
        if jid:
            hit = _version_index().get(jid)
            if not hit:
                return self._err("成品不存在", 404)
            meta = library.load_meta(str(STORE.versions_dir(hit[0])), jid)
            if meta is None:
                return self._err("成品不存在", 404)
            prompts = _clean_prompts(body.get("prompts") or {})
            meta.setdefault("work", {})["edit_prompts"] = prompts
            library.save_meta(str(STORE.versions_dir(hit[0])), jid, meta)
            return self._json({"ok": True, "count": len(prompts)})
        key = str(body.get("key") or "")
        if not key:
            return self._err("缺少 key")
        save_prompts(key, body.get("prompts") or {})
        return self._json({"ok": True, "count": len(load_prompts(key))})

    def api_prompt_suggest(self):
        name = self._query().get("name", "")
        if not name:
            return self._err("缺少 name")
        return self._json({"ok": True, "suggestion": suggest_prompt(name)})

    def api_prompt_preview(self, body: dict):
        name = str(body.get("name") or "")
        if not name:
            return self._err("缺少 name")
        try:
            w = int(body.get("w") or 0)
            h = int(body.get("h") or 0)
        except (TypeError, ValueError):
            w = h = 0
        style = str(body.get("style") or "")
        region_prompt = str(body.get("regionPrompt") or "")
        part_prompt = str(body.get("partPrompt") or "")
        group = str(body.get("group") or "")
        part_prompts = {group: part_prompt} if group and part_prompt else {}
        prompt = build_part_prompt(name, max(1, w), max(1, h), style,
                                   part_prompts=part_prompts, region_prompt=region_prompt)
        return self._json({"ok": True, "prompt": prompt,
                           "negative": build_negative(name, region_prompt)})

    # ================================================================
    # 动画对比（rig）
    # ================================================================

    def api_rig(self):
        q = self._query()
        jid = q.get("job", "")
        if jid:
            job = load_rig(jid)
        else:
            job = load_source_rig(q.get("key", ""))
        if job is None:
            return self._err("任务或资产不存在", 404)
        a = job.asset
        meta = getattr(job, "meta", None) or {}
        if not meta and job.out_dir:
            hit = _version_index().get(job.id)
            if hit:
                meta = library.load_meta(str(STORE.versions_dir(hit[0])), job.id) or {}
        work = meta.get("work") or {}
        src = meta.get("source") or {}
        ready_new = os.path.exists(os.path.join(job.out_dir, "texture.png")) if job.out_dir else False
        is_source = job.status == "source"
        stamps = [work.get("finished_at"), work.get("edge_repaired_at"), work.get("alpha_repaired_at")]
        stamps = [float(x) for x in stamps if isinstance(x, (int, float))]
        revision = max(stamps) if stamps else 0
        return self._json({
            "ok": True, "job": job.id, "status": job.status, "isSource": is_source,
            "asset": a.public(), "skel": os.path.basename(a.skel_path) if a.skel_path else None,
            "json": os.path.basename(a.json_path) if a.json_path else None,
            "atlas": os.path.basename(a.atlas_path), "png": os.path.basename(a.png_paths[0]),
            "hasNew": ready_new, "revision": revision,
            "displayName": meta.get("display_name") or (a.name + ("（原始）" if is_source else "_换皮")),
            "spineVersion": src.get("spine_version") or a.spine_version,
            "processed": work.get("processed"), "totalRegions": work.get("total_regions"),
            "engine": work.get("engine"), "style": work.get("style") or "",
            "seconds": work.get("seconds"), "sourceKey": src.get("key") or a.key,
        })

    def rig_file(self, path: str):
        raw = urllib.parse.unquote(path)
        parts = [x for x in raw.split("/") if x]
        if len(parts) < 4:
            return self._err("路径不完整", 400)
        job = load_rig(parts[1])
        variant = parts[2]
        fname = parts[-1]
        if job is None:
            return self._err("任务不存在", 404)
        a = job.asset
        low = fname.lower()
        src = None
        ctype = "application/octet-stream"
        if low.endswith(".skel"):
            src, ctype = a.skel_path, "application/octet-stream"
        elif low.endswith(".json"):
            src, ctype = a.json_path, "application/json; charset=utf-8"
        elif low.endswith(".atlas"):
            src, ctype = a.atlas_path, "text/plain; charset=utf-8"
        elif low.endswith((".png", ".webp", ".jpg", ".jpeg")):
            ctype = "image/png" if low.endswith(".png") else "image/" + low.rsplit(".", 1)[-1]
            if variant == "new":
                cand = os.path.join(job.out_dir, "texture.png")
                src = cand if os.path.exists(cand) else None
            else:
                for p in a.png_paths:
                    if os.path.basename(p) == fname:
                        src = p
                        break
                if src is None and a.png_paths:
                    src = a.png_paths[0]
        if not src or not os.path.exists(src):
            return self._err("文件不存在", 404)
        return self._send(200, Path(src).read_bytes(), ctype, cache="no-cache")


def main():
    STORE.migrate_legacy()
    try:
        made = STORE.warm_covers()
        if made:
            print(f"  补齐成品封面: {made} 张")
    except Exception as e:
        print("  封面补齐失败:", e)
    refresh_assets()
    host = CONFIG.get("host", "127.0.0.1")
    port = int(CONFIG.get("port", 8777))
    server = ThreadingHTTPServer((host, port), Handler)
    url = f"http://{host}:{port}/"
    print("=" * 58)
    print("  Spine Reskin Studio · 浏览 + 换装")
    for m in mounts():
        print(f"  素材库: {m['path']}")
    print(f"  文件库: {LIB_DIR}")
    print(f"  服务地址: {url}")
    print("  按 Ctrl+C 退出")
    print("=" * 58)

    def open_browser():
        time.sleep(0.8)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    if "--no-browser" not in sys.argv:
        threading.Thread(target=open_browser, daemon=True).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")


if __name__ == "__main__":
    main()
