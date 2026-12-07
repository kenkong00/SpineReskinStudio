# -*- coding: utf-8 -*-
"""UI 冒烟测试：用 Edge headless + CDP 打开本地服务，模拟浏览/文件库/工作台。"""
from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
import socket

import websocket

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "work", "ui")
os.makedirs(OUT, exist_ok=True)


class CDP:
    def __init__(self, ws_url):
        self.ws = websocket.create_connection(ws_url, timeout=30)
        self.seq = 0
        self.events = []

    def call(self, method, params=None):
        self.seq += 1
        self.ws.send(json.dumps({"id": self.seq, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == self.seq:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})
            if "method" in msg:
                self.events.append(msg)

    def js(self, expr, await_promise=False):
        r = self.call("Runtime.evaluate", {
            "expression": expr, "returnByValue": True, "awaitPromise": await_promise,
            "userGesture": True,
        })
        if r.get("exceptionDetails"):
            raise RuntimeError(r["exceptionDetails"].get("text") + " " + json.dumps(
                r["exceptionDetails"].get("exception", {}), ensure_ascii=False))
        return r.get("result", {}).get("value")

    def shot(self, name):
        data = self.call("Page.captureScreenshot", {"format": "png"})["data"]
        path = os.path.join(OUT, name)
        with open(path, "wb") as f:
            f.write(base64.b64decode(data))
        print("SHOT", path)


def launch(url: str):
    profile = tempfile.mkdtemp(prefix="edge-probe-")
    port = free_port()
    args = [
        EDGE, "--headless=new", f"--remote-debugging-port={port}",
        f"--user-data-dir={profile}", "--window-size=1440,900",
        "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
        "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
        url,
    ]
    proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(80):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/json", timeout=1) as r:
                tabs = json.loads(r.read().decode("utf-8"))
            page = next((t for t in tabs if t.get("type") == "page" and "127.0.0.1" in t.get("url", "")), None)
            if page:
                return proc, page["webSocketDebuggerUrl"]
        except Exception:
            pass
        time.sleep(0.25)
    proc.terminate()
    raise RuntimeError("浏览器启动失败")


def main():
    proc, ws = launch("http://127.0.0.1:8777/")
    c = CDP(ws)
    c.call("Runtime.enable")
    c.call("Page.enable")
    c.call("Log.enable")
    time.sleep(3.5)

    print("TITLE", c.js("document.title"))
    print("VIEW", c.js("document.querySelector('#app').dataset.view"))
    c.shot("01-browse.png")

    print("mounts", c.js("document.querySelectorAll('#brList .br-row.mount').length"))
    c.js("document.querySelector('#brList .br-row.mount').click()")
    time.sleep(0.4)
    print("folders", c.js("document.querySelectorAll('#brList [data-folder]').length"))

    # 逐层展开所有分类（每次点击都会重渲染，必须重新查找）
    for _ in range(24):
        more = c.js("(() => { const r=[...document.querySelectorAll('#brList [data-folder]')].find(x=>!x.querySelector('.br-twist.open')); if(!r) return 0; r.click(); return 1; })()")
        if not more:
            break
        time.sleep(0.15)
    print("files", c.js("document.querySelectorAll('#brList .br-file').length"))
    c.shot("02-tree.png")
    c.js("document.querySelector('#brList .br-file').click()")
    time.sleep(3)
    print("asset", c.js("document.querySelector('#brName').textContent"))
    print("anims", c.js("document.querySelectorAll('#brAnimList .anim-row').length"))
    print("status", c.js("document.querySelector('#brStatus').textContent"))
    c.shot("03-asset.png")

    # 切动作 tab
    c.js("document.querySelector('#brTabs [data-tab=anim]').click()")
    time.sleep(0.3)
    print("animTab", c.js("document.querySelector('#brAnimList').innerText.slice(0,120)"))
    c.shot("04-animtab.png")

    # 文件库
    c.js("document.querySelectorAll('.navbtn')[1].click()")
    time.sleep(1.2)
    print("libCards", c.js("document.querySelectorAll('#docGrid .doc-card').length"))
    print("docCount", c.js("document.querySelector('#docCount').textContent"))
    c.shot("05-library.png")

    # 打开第一个换装文件
    c.js("document.querySelector('#docGrid .doc-card').click()")
    time.sleep(4)
    print("studioView", c.js("document.querySelector('#app').dataset.view"))
    print("studioTitle", c.js("document.querySelector('#wsFileTitle').textContent"))
    print("versions", c.js("document.querySelectorAll('#versionList .product-item').length"))
    print("parts", c.js("document.querySelectorAll('#partsGrid .part-card').length"))
    c.js("document.querySelector('#modeSwitch [data-mode=parts]').click()")
    time.sleep(0.8)
    c.shot("06-studio.png")
    c.js("document.querySelector('#modeSwitch [data-mode=anim]').click()")
    time.sleep(3)
    c.shot("07-anim.png")

    errs = [e for e in c.events if e.get("method") in ("Runtime.exceptionThrown", "Log.entryAdded")]
    print("CONSOLE_ERRORS", len(errs))
    for e in errs[:8]:
        p = e.get("params", {})
        if e["method"] == "Runtime.exceptionThrown":
            print(" EXC", p.get("exceptionDetails", {}).get("text"),
                  p.get("exceptionDetails", {}).get("exception", {}).get("description", "")[:300])
        else:
            entry = p.get("entry", {})
            if entry.get("level") in ("error", "warning"):
                print(" LOG", entry.get("level"), entry.get("text", "")[:300])

    try:
        c.call("Browser.close")
    except Exception:
        pass
    c.ws.close()
    proc.terminate()


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print("FAILED", repr(e))
        sys.exit(1)
