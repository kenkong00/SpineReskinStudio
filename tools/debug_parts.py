# -*- coding: utf-8 -*-
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_probe import CDP, launch

proc, ws = launch("http://127.0.0.1:8777/")
c = CDP(ws)
c.call("Runtime.enable")
time.sleep(4)
for _ in range(30):
    if c.js("document.querySelectorAll('.navbtn').length"):
        break
    time.sleep(0.3)
print("nav", c.js("document.querySelectorAll('.navbtn').length"))
c.js("document.querySelectorAll('.navbtn')[1].click()")
for _ in range(30):
    if c.js("document.querySelectorAll('#docGrid .doc-card').length"):
        break
    time.sleep(0.3)
print("cards", c.js("document.querySelectorAll('#docGrid .doc-card').length"))
c.js("document.querySelector('#docGrid .doc-card').click()")
time.sleep(4)
c.js("document.querySelector('#modeSwitch [data-mode=parts]').click()")
time.sleep(1)
expr = """(() => {
  const ids=['viewStudio','partsView','partStage','partsGrid','animView'];
  const out={};
  for (const id of ids){ const el=document.getElementById(id); if(!el){out[id]=null;continue;} const r=el.getBoundingClientRect(); const cs=getComputedStyle(el); out[id]={x:r.x,y:r.y,w:r.width,h:r.height,display:cs.display,overflow:cs.overflow,rows:cs.gridTemplateRows,hidden:el.hidden}; }
  const dock=document.querySelector('.parts-dock'); if(dock){const r=dock.getBoundingClientRect();const cs=getComputedStyle(dock);out.dock={x:r.x,y:r.y,w:r.width,h:r.height,display:cs.display,overflow:cs.overflow,hidden:dock.hidden};}
  const tb=document.querySelector('.parts-toolbar'); if(tb){const r=tb.getBoundingClientRect();out.toolbar={x:r.x,y:r.y,w:r.width,h:r.height};}
  out.cards=document.querySelectorAll('#partsGrid .part-card').length;
  out.mode=[...document.querySelectorAll('#modeSwitch button')].map(b=>({t:b.textContent,on:b.classList.contains('active')}));
  return out;
})()"""
print(json.dumps(c.js(expr), ensure_ascii=False, indent=2))
c.shot("debug-parts.png")
try: c.call("Browser.close")
except Exception: pass
c.ws.close(); proc.terminate()
