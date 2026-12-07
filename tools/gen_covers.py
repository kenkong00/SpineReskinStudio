"""生成资产库 / 成品列表角色封面。

用无头 Edge 打开 web/render.html（透明背景），把 Spine 角色渲染成 512×512 PNG。
- 源资产封面：work/cache/<digest>/cover.png（/media/assetthumb 会优先返回）
- 成品封面：work/out/<job>/cover.png（/media/out?f=cover.png）
"""
import json
import os
import subprocess
import sys
import time
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = os.environ.get("SPINE_STUDIO_BASE", "http://127.0.0.1:8777")
EDGE = os.environ.get(
    "SPINE_EDGE",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
)
WORK = ROOT / "work"


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def digest(key):
    return uuid.uuid5(uuid.NAMESPACE_URL, "spine-prompts:" + key).hex[:16]


def shot(url, out):
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.exists() and out.stat().st_size > 2000:
        return "skip"
    tmp = out.with_suffix(".tmp.png")
    cmd = [
        EDGE,
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        "--window-size=512,512",
        "--default-background-color=00000000",
        "--virtual-time-budget=12000",
        "--screenshot=" + str(tmp),
        url,
    ]
    try:
        subprocess.run(cmd, timeout=35, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if tmp.exists() and tmp.stat().st_size > 2000:
            os.replace(tmp, out)
            return f"ok {out.stat().st_size}"
        return "empty"
    except Exception as e:
        return f"fail {e}"
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass


def main():
    only = sys.argv[1] if len(sys.argv) > 1 else ""
    assets = get("/api/assets")
    count = 0
    for group in assets.get("groups", []):
        for item in group.get("items", []):
            key = item.get("key", "")
            if not key or not (item.get("skel") or item.get("json")):
                continue
            if only and only not in key:
                continue
            out = WORK / "cache" / digest(key) / "cover.png"
            res = shot(f"{BASE}/render.html?key={urllib.parse.quote(key)}&size=512", out)
            print(f"[asset] {key} -> {res}")
            count += 1

    lib = get("/api/library")
    for p in lib.get("items", []):
        if p.get("status") != "done":
            continue
        jid = p.get("id", "")
        if only and only not in jid and only not in (p.get("source") or {}).get("key", ""):
            continue
        out = WORK / "out" / jid / "cover.png"
        res = shot(f"{BASE}/render.html?job={urllib.parse.quote(jid)}&size=512", out)
        print(f"[product] {jid} -> {res}")
        count += 1
    print(f"done, {count} candidates")


if __name__ == "__main__":
    import urllib.parse  # noqa: E402
    main()
