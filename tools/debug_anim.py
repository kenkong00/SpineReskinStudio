# -*- coding: utf-8 -*-
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui_probe import CDP, launch

proc, ws = launch("http://127.0.0.1:8777/")
c = CDP(ws)
c.call("Runtime.enable"); c.call("Log.enable"); c.call("Network.enable")
time.sleep(4)
for _ in range(30):
    if c.js("document.querySelectorAll('.navbtn').length"):
        break
    time.sleep(0.3)
c.js("document.querySelectorAll('.navbtn')[1].click()")
for _ in range(30):
    if c.js("document.querySelectorAll('#docGrid .doc-card').length"):
        break
    time.sleep(0.3)
c.js("document.querySelector('#docGrid .doc-card').click()")
time.sleep(4)
c.js("document.querySelector('#modeSwitch [data-mode=anim]').click()")
time.sleep(5)
print("anim", c.js("""(() => ({ mode:[...document.querySelectorAll('#modeSwitch button')].map(b=>({t:b.textContent,on:b.classList.contains('active')})), host:document.querySelector('#animView').innerText.slice(0,200), canvas:document.querySelectorAll('#animView canvas').length }))()"""))
c.shot("debug-anim.png")
reqs=[e for e in c.events if e.get('method')=='Network.responseReceived']
bad=[r['params']['response'] for r in reqs if r['params']['response'].get('status',200)>=400]
print('BAD',len(bad))
for r in bad[:12]: print(r.get('status'), r.get('url')[:150])
errs=[e for e in c.events if e.get('method')=='Log.entryAdded' and e['params']['entry'].get('level')=='error']
print('ERR',len(errs))
for e in errs[:6]: print(' ', e['params']['entry'].get('text','')[:200])
try: c.call("Browser.close")
except Exception: pass
c.ws.close(); proc.terminate()
