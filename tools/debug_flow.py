# -*- coding: utf-8 -*-
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_probe import CDP, launch

proc, ws = launch("http://127.0.0.1:8777/")
c = CDP(ws)
c.call("Runtime.enable"); c.call("Log.enable")
time.sleep(4.5)
for _ in range(30):
    if c.js("document.querySelectorAll('#brList .br-row.mount').length"):
        break
    time.sleep(0.3)
c.js("document.querySelector('#brList .br-row.mount').click()")
time.sleep(0.3)
for _ in range(40):
    more = c.js("(() => { const r=[...document.querySelectorAll('#brList [data-folder]')].find(x=>!x.querySelector('.br-twist.open')); if(!r) return 0; r.click(); return 1; })()")
    if not more: break
    time.sleep(0.08)
# 找 pet0004 的文件行
print("file", c.js("""(() => {
  const rows=[...document.querySelectorAll('#brList .br-file')];
  const r=rows.find(x=>x.textContent.includes('pet0004')) || rows[0];
  r.click(); return r.textContent.trim().slice(0,80);
})()"""))
time.sleep(2.2)
print("browse", c.js("""(() => ({ name:document.querySelector('#brName').textContent, zoom:document.querySelector('#zoomVal').textContent, status:document.querySelector('#brStatus').textContent, btn:document.querySelector('#brOpenTool').textContent, chip:document.querySelector('#brDocChip').textContent, chipHidden:document.querySelector('#brDocChip').hidden }))()"""))
c.js("document.querySelector('#brOpenTool').click()")
time.sleep(3)
print("studio", c.js("""(() => ({ view:document.querySelector('#viewStudio').style.display, title:document.querySelector('#stDocName')?.textContent, versions:[...document.querySelectorAll('#versionList .ver-row')].map(x=>x.textContent.replace(/\\s+/g,' ').trim().slice(0,60)), count:document.querySelector('#versionCount')?.textContent, parts:document.querySelectorAll('#partList .part-row').length }))()"""))
c.shot("debug-flow-studio.png")
# 回浏览，舞台是否还在
c.js("document.querySelector('.navbtn[data-view=browse]').click()")
time.sleep(1)
print("back", c.js("""(() => ({ view:document.querySelector('#app').dataset.view, name:document.querySelector('#brName').textContent, canvas:[document.querySelector('#brStage canvas')?.width,document.querySelector('#brStage canvas')?.height] }))()"""))
c.shot("debug-flow-back.png")
errs=[e for e in c.events if e.get('method')=='Log.entryAdded' and e['params']['entry'].get('level')=='error']
print('ERRORS', len(errs))
for e in errs[:8]: print(' ', e['params']['entry'].get('text','')[:160])
c.ws.close(); proc.terminate()
