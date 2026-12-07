# -*- coding: utf-8 -*-
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_probe import CDP, launch

proc, ws = launch("http://127.0.0.1:8777/")
c = CDP(ws)
c.call("Runtime.enable")
time.sleep(4)
for _ in range(40):
    if c.js("window.__browse && window.__browse.lib && window.__browse.lib.files && window.__browse.lib.files.length"):
        break
    time.sleep(0.3)
print("assets", c.js("window.__browse.lib.files.length"))
expr = """(async () => {
  const b=window.__browse, out=[];
  for (const a of b.lib.files) {
    try {
      b.engine.clear();
      const i=await b.engine.addInstance(a,{loop:true});
      await new Promise(r=>setTimeout(r,80));
      const bb=i.spine.getBounds();
      out.push({name:a.name, key:a.key, skins:(i.data.skins||[]).map(s=>s.name).join('|'), att:i.spine.skeleton.slots.filter(s=>s.getAttachment()).length, slots:i.spine.skeleton.slots.length, bounds:[Math.round(bb.width),Math.round(bb.height)]});
    } catch(e) { out.push({name:a.name,key:a.key,err:String(e && e.message || e)}); }
  }
  b.engine.clear();
  return out;
})()"""
res = c.js(expr, await_promise=True)
print(json.dumps(res, ensure_ascii=False, indent=1))
try: c.call("Browser.close")
except Exception: pass
c.ws.close(); proc.terminate()
