# -*- coding: utf-8 -*-
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_probe import CDP, launch, OUT


def main():
    proc, ws = launch("http://127.0.0.1:8777/")
    c = CDP(ws)
    c.call("Runtime.enable"); c.call("Page.enable"); c.call("Log.enable")
    time.sleep(4.5)
    print("rows", c.js("document.querySelectorAll('#brList .br-row').length"))
    c.js("document.querySelector('#brList .br-row.mount').click()")
    time.sleep(0.3)
    for _ in range(40):
        more = c.js("(() => { const r=[...document.querySelectorAll('#brList [data-folder]')].find(x=>!x.querySelector('.br-twist.open')); if(!r) return 0; r.click(); return 1; })()")
        if not more: break
        time.sleep(0.08)
    print("files", c.js("document.querySelectorAll('#brList .br-file').length"))
    c.js("document.querySelector('#brList .br-file').click()")
    time.sleep(2.5)
    info = c.js("""(() => {
      const b = window.__browse;
      const e = b.engine;
      const inst = b.inst;
      const cvs = e.app.view;
      return {
        canvas: [cvs.width, cvs.height],
        client: [cvs.clientWidth, cvs.clientHeight],
        renderer: [e.app.renderer.width, e.app.renderer.height, e.app.renderer.resolution],
        cam: {...e.cam},
        instances: e.instances.length,
        playing: e.playing,
        hidden: inst ? inst.hidden : null,
        visible: inst ? inst.spine.visible : null,
        pos: inst ? [inst.spine.x, inst.spine.y] : null,
        scale: inst ? inst.spine.scale.x : null,
        bounds: inst ? (() => { const b2 = inst.spine.getBounds(); return [b2.x,b2.y,b2.width,b2.height]; })() : null,
        viewW: e.viewW, viewH: e.viewH,
      };
    })()""")
    print(json.dumps(info, ensure_ascii=False, indent=2))
    c.shot("debug-stage.png")
    c.ws.close(); proc.terminate()


if __name__ == "__main__":
    main()
