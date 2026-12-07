# -*- coding: utf-8 -*-
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_probe import CDP, launch

proc, ws = launch("http://127.0.0.1:8777/")
c = CDP(ws)
c.call("Runtime.enable"); c.call("Network.enable")
time.sleep(4.5)
c.js("document.querySelector('#brList .br-row.mount').click()")
time.sleep(0.3)
for _ in range(40):
    more = c.js("(() => { const r=[...document.querySelectorAll('#brList [data-folder]')].find(x=>!x.querySelector('.br-twist.open')); if(!r) return 0; r.click(); return 1; })()")
    if not more: break
    time.sleep(0.08)
c.js("document.querySelector('#brList .br-file').click()")
time.sleep(2.5)
expr = """(() => {
  const b=window.__browse, i=b.inst, d=i.data;
  const atts = [];
  for (const s of i.spine.skeleton.slots) { const a = s.getAttachment(); atts.push({slot:s.data.name, att: a ? (a.constructor && a.constructor.name) : null}); }
  const pages = (i.spine.spineData && i.spine.spineData.pages) || [];
  const atlas = i.spine.atlas || null;
  const skins = (d.skins||[]).map(s=>({name:s.name, slots:Object.keys(s.attachments||{}).length}));
  return {
    skins, atts: atts.slice(0,20), attCount: atts.filter(x=>x.att).length,
    anim: i.anim, tracks: i.spine.state.tracks.length,
    trackTime: i.spine.state.tracks[0] ? i.spine.state.tracks[0].time : null,
    pages: pages.length, atlasRegions: atlas ? atlas.regions.length : null,
    defaultSkin: d.defaultSkin ? d.defaultSkin.name : null,
    slots: d.slots.length, errors: b._errors||null,
    spineScale: [i.spine.scale.x, i.spine.scale.y],
    worldAlpha: i.spine.worldAlpha,
    renderable: i.spine.renderable,
  };
})()"""
print(json.dumps(c.js(expr), ensure_ascii=False, indent=2))
print("manual skin", c.js("""(() => { const i=window.__browse.inst, d=i.data; d.defaultSkin=d.skins[0]; i.spine.skeleton.setSkin(d.skins[0]); i.spine.skeleton.setToSetupPose(); i.spine.update(0); const att=i.spine.skeleton.slots[0].getAttachment(); const b=i.spine.getLocalBounds(); return {att: att?att.constructor.name:null, bounds:[b.x,b.y,b.width,b.height]}; })()"""))
print("setup bounds", c.js("""(() => { const i=window.__browse.inst; i.spine.skeleton.setToSetupPose(); i.spine.update(0); const b=i.spine.getLocalBounds(); return [b.x,b.y,b.width,b.height]; })()"""))
c.shot("debug-stage2.png")
reqs = [e for e in c.events if e.get("method") == "Network.responseReceived"]
bad = [r["params"]["response"] for r in reqs if r["params"]["response"].get("status", 200) >= 400]
print("BAD", len(bad))
for r in bad[:15]:
    print(r.get("status"), r.get("url")[:160])
c.ws.close(); proc.terminate()
