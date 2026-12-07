# -*- coding: utf-8 -*-
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_probe import CDP, launch

proc, ws = launch("http://127.0.0.1:8777/")
c = CDP(ws)
c.call("Runtime.enable")
time.sleep(4.5)
for _ in range(40):
    if c.js("document.querySelectorAll('#brList .br-row.mount').length"):
        break
    time.sleep(0.3)
c.js("document.querySelector('#brList .br-row.mount').click()")
time.sleep(0.3)
for _ in range(40):
    more = c.js("(() => { const r=[...document.querySelectorAll('#brList [data-folder]')].find(x=>!x.querySelector('.br-twist.open')); if(!r) return 0; r.click(); return 1; })()")
    if not more: break
    time.sleep(0.08)
c.js("[...document.querySelectorAll('#brList .br-file')].find(x=>x.textContent.includes('pet0004')).click()")
time.sleep(2)
c.js("document.querySelector('#brOpenTool').click()")
time.sleep(2.5)
expr = """(() => {
  const ids=['viewStudio','partsView','partStage','partsGrid','animView'];
  const out={};
  for (const id of ids){ const el=document.getElementById(id); if(!el){out[id]=null;continue;} const r=el.getBoundingClientRect(); const cs=getComputedStyle(el); out[id]={x:r.x,y:r.y,w:r.width,h:r.height,display:cs.display,overflow:cs.overflow,rows:cs.gridTemplateRows}; }
  const dock=document.querySelector('.parts-dock'); if(dock){const r=dock.getBoundingClientRect();const cs=getComputedStyle(dock);out.dock={x:r.x,y:r.y,w:r.width,h:r.height,display:cs.display,overflow:cs.overflow};}
  const tb=document.querySelector('.parts-toolbar'); if(tb){const r=tb.getBoundingClientRect();out.toolbar={x:r.x,y:r.y,w:r.width,h:r.height};}
  out.cards=document.querySelectorAll('#partsGrid .part-card').length;
  out.mode=[...document.querySelectorAll('#modeSwitch button')].map(b=>({t:b.textContent,on:b.classList.contains('active')}));
  return out;
})()"""
print(json.dumps(c.js(expr), ensure_ascii=False, indent=2))
c.shot("debug-studio-layout.png")
c.ws.close(); proc.terminate()
