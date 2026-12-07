# -*- coding: utf-8 -*-
import os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_probe import CDP, launch
proc, ws = launch("http://127.0.0.1:8777/")
c = CDP(ws); c.call("Runtime.enable")
time.sleep(4)
for _ in range(30):
    if c.js("document.querySelectorAll('#brList .br-row.mount').length"): break
    time.sleep(0.3)
c.js("document.querySelector('#brList .br-row.mount').click()")
time.sleep(0.4)
c.js("document.querySelector('#brGrid').click()")
time.sleep(1)
print("view", c.js("window.__browse.view"), "cards", c.js("document.querySelectorAll('#brList .br-file').length"))
c.shot("08-grid.png")
try: c.call("Browser.close")
except Exception: pass
c.ws.close(); proc.terminate()
