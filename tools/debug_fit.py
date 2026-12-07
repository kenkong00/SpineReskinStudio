# -*- coding: utf-8 -*-
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_probe import CDP, launch

proc, ws = launch("http://127.0.0.1:8777/")
c = CDP(ws)
c.call("Runtime.enable")
time.sleep(4.5)
c.js("document.querySelector('#brList .br-row.mount').click()")
time.sleep(0.3)
for _ in range(40):
    more = c.js("(() => { const r=[...document.querySelectorAll('#brList [data-folder]')].find(x=>!x.querySelector('.br-twist.open')); if(!r) return 0; r.click(); return 1; })()")
    if not more: break
    time.sleep(0.08)
c.js("document.querySelector('#brList .br-file').click()")
time.sleep(2)
print("before", c.js("(() => { const b=window.__browse,e=b.engine,i=b.inst; return {cam:{...e.cam}, view:[e.viewW,e.viewH], mount:[e.mount.clientWidth,e.mount.clientHeight], bounds:(()=>{const x=i.spine.getBounds();return [x.x,x.y,x.width,x.height]})()}; })()"))
print("fit->", c.js("(() => { const e=window.__browse.engine; e.fit(70,true); return {cam:{...e.cam}}; })()"))
time.sleep(0.4)
print("after", c.js("(() => { const e=window.__browse.engine; return {cam:{...e.cam}, label:document.querySelector('#brZoom')?.textContent}; })()"))
c.shot("debug-fit.png")
c.ws.close(); proc.terminate()
