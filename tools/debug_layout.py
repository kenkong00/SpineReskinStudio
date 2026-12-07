# -*- coding: utf-8 -*-
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_probe import CDP, launch

proc, ws = launch("http://127.0.0.1:8777/")
c = CDP(ws)
c.call("Runtime.enable")
time.sleep(2.5)
expr = """(() => {
  const ids=['app','viewBrowse','brStage','brList','viewLibrary','viewStudio','viewBrowse'];
  const o={};
  for (const id of ids){ const el=document.getElementById(id); if(el){ const r=el.getBoundingClientRect(); const cs=getComputedStyle(el); o[id]={x:r.x,y:r.y,w:Math.round(r.width),h:Math.round(r.height),display:cs.display,minH:cs.minHeight,overflow:cs.overflow}; } }
  const b=document.querySelector('.browse'); if(b){const r=b.getBoundingClientRect(); o['.browse']={w:Math.round(r.width),h:Math.round(r.height)};}
  const sw=document.querySelector('.browse-stage-wrap'); if(sw){const r=sw.getBoundingClientRect(); o['stage-wrap']={w:Math.round(r.width),h:Math.round(r.height)};}
  o.inner=[innerWidth,innerHeight]; o.body=[document.body.clientWidth,document.body.clientHeight];
  return o;
})()"""
print(json.dumps(c.js(expr), ensure_ascii=False, indent=2))
c.ws.close(); proc.terminate()
