/* ============================================================
   动画演示 —— 原始 / 换皮后 双 Spine 同步播放
   以模块方式挂到主界面中间，不再单独开页面
   ============================================================ */

(function () {
  'use strict';

  const PXC = () => window.PIXI && window.PIXI.spine && window.PIXI.spine.core;
  const CHECKER =
    'linear-gradient(45deg,#0d1115 25%,transparent 25%) 0 0/18px 18px,' +
    'linear-gradient(-45deg,#0d1115 25%,transparent 25%) 0 9px/18px 18px,' +
    'linear-gradient(45deg,transparent 75%,#0d1115 75%) 9px -9px/18px 18px,' +
    'linear-gradient(-45deg,transparent 75%,#0d1115 75%) -9px 0/18px 18px,#090c10';

  const ANIM_CN = {
    idle: '待机', stand: '站立', wait: '等待', walk: '走', run: '跑', jump: '跳',
    attack: '攻击', atk: '攻击', magicattack: '魔法攻击', skill: '技能',
    death: '死亡', die: '死亡', gotattack: '受击', hit: '受击', hurt: '受伤',
    fly: '飞行', spawn: '出场', win: '胜利', lose: '失败', start: '开始',
    loop: '循环', move: '移动', dash: '冲刺', cast: '施法', smash: '重击',
  };

  const ANIM_WORDS = [
    [/idle/i, '待机'], [/stand/i, '站立'], [/wait/i, '等待'], [/run/i, '跑'],
    [/walk/i, '走'], [/jump/i, '跳'], [/attack|atk/i, '攻击'], [/skill|magic/i, '技能'],
    [/death|die/i, '死亡'], [/hit|hurt|gotattack/i, '受击'], [/dodge/i, '闪避'],
    [/carry/i, '抱'], [/clink|glass/i, '碰杯'], [/photograph|camera|photo/i, '拍照'],
    [/dance/i, '跳舞'], [/sleep/i, '睡觉'], [/eat/i, '吃'], [/sit/i, '坐'],
    [/sad/i, '难过'], [/happy|joy|smile/i, '开心'], [/angry/i, '生气'], [/shy/i, '害羞'],
    [/start/i, '开始'], [/end/i, '结束'], [/loop/i, '循环'],
  ];

  function cnForAnim(name) {
    const lower = String(name || '').toLowerCase();
    const exact = ANIM_CN[lower];
    if (exact) return exact;
    for (const [re, cn] of ANIM_WORDS) if (re.test(lower)) return cn;
    return '';
  }

  function shortAnimName(name) {
    const s = String(name || '');
    return s.includes('/') ? s.split('/').pop() : s;
  }

  const COMMON_ANIM = ['idle', 'stand', 'wait', 'run', 'walk', 'attack', 'skill', 'death', 'hit', 'dodge'];

  const BG_OPTIONS = [
    ['checker', '透明格'], ['#1b2030', '深空'], ['#242a3a', '暗紫'],
    ['#dfe8f2', '浅灰'], ['#bfe3ff', '天蓝'], ['#c9edc9', '草绿'], ['#f3c9d6', '粉'],
  ];

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  let ctx = null;

  function destroy() {
    if (!ctx) return;
    try { ctx.ro && ctx.ro.disconnect(); } catch (e) {}
    // 成品更新后重新 mount 时必须释放旧纹理；只清 DOM 会让 PIXI
    // 继续复用同一 URL 的旧 BaseTexture，动画就还是上一版。
    try { ctx.app && ctx.app.destroy(true, { children: true, texture: true, baseTexture: true }); } catch (e) {}
    try { ctx.host.innerHTML = ''; } catch (e) {}
    ctx = null;
  }

  function waitPages(atlas) {
    const pages = (atlas.pages || []).filter((p) => p && p.baseTexture);
    return Promise.all(pages.map((p) => new Promise((res) => {
      const bt = p.baseTexture;
      if (bt.valid) return res();
      let done = false;
      const fin = () => { if (!done) { done = true; res(); } };
      bt.once('loaded', fin);
      bt.once('error', fin);
      setTimeout(fin, 8000);
    })));
  }

  function normalizeSkins(src) {
    if (!src || typeof src !== 'object') return src;
    const sk = src.skins;
    if (sk && typeof sk === 'object' && !Array.isArray(sk)) {
      src.skins = Object.keys(sk).map((name) => {
        const v = sk[name] || {};
        return { name: name, attachments: v.attachments || v };
      });
    }
    return src;
  }

  async function loadRig(info) {
    const c = PXC();
    if (!c) throw new Error('PIXI Spine 运行时未加载，检查 vendor/pixi-spine.js');

    const job = info.job;
    const base = '/rig/' + encodeURIComponent(job) + '/';
    const skelName = info.skel || info.json;
    if (!skelName) throw new Error('这套资产没有 .skel / .json，无法播放动画。');
    const isJson = /\.json$/i.test(skelName);
    // 成品每次更新 revision 都会变化，必须带进纹理 URL；
    // 否则 PIXI 的 BaseTexture 全局缓存会继续拿上一版图。
    const qv = '?v=' + encodeURIComponent(String(info.revision || '0'));

    const [skelRaw, atlasText] = await Promise.all([
      fetch(base + 'orig/' + encodeURIComponent(skelName) + qv).then((r) => {
        if (!r.ok) throw new Error('骨架读取失败：' + skelName);
        return isJson ? r.json() : r.arrayBuffer();
      }),
      fetch(base + 'orig/' + encodeURIComponent(info.atlas) + qv).then((r) => {
        if (!r.ok) throw new Error('图集读取失败：' + info.atlas);
        return r.text();
      }),
    ]);

    const readData = (atlas, src) => {
      const loader = new (c.AtlasAttachmentLoader)(atlas);
      if (isJson) return new (c.SkeletonJson)(loader).readSkeletonData(normalizeSkins(src));
      return new (c.SkeletonBinary)(loader).readSkeletonData(new Uint8Array(src));
    };

    const buildAtlas = (variant, text) => new Promise((resolve, reject) => {
      try {
        new (c.TextureAtlas)(
          text,
          (line, cb) => cb(PIXI.BaseTexture.from(base + variant + '/' + encodeURIComponent(line) + qv)),
          (a) => (a ? resolve(a) : reject(new Error('图集页图片加载失败：' + variant)))
        );
      } catch (e) { reject(e); }
    });

    const atlasA = await buildAtlas('orig', atlasText);
    await waitPages(atlasA);
    const dataA = readData(atlasA, skelRaw);

    let dataB = null;
    if (info.hasNew) {
      const newText = await fetch(base + 'new/' + encodeURIComponent(info.atlas) + qv).then((r) => {
        if (!r.ok) throw new Error('换皮图集读取失败');
        return r.text();
      });
      const atlasB = await buildAtlas('new', newText);
      await waitPages(atlasB);
      dataB = readData(atlasB, skelRaw);
    }
    return { dataA, dataB };
  }

  function buildDom(host, info) {
    host.innerHTML = `
      <div class="anim-view">
        <div class="anim-toolbar">
          <button class="btn sm primary" data-act="play">暂停</button>
          <button class="btn sm ghost" data-act="prev" title="上一帧">◀</button>
          <button class="btn sm ghost" data-act="next" title="下一帧">▶</button>
          <label class="lb">动作</label>
          <select class="mini-select" data-role="anim"></select>
          <label class="lb">皮肤</label>
          <select class="mini-select" data-role="skin"></select>
          <label class="lb">速度</label>
          <input type="range" data-role="speed" min="0.1" max="2" step="0.05" value="1">
          <span class="val" data-role="speedv">1.00×</span>
          <span class="spacer"></span>
          <label class="lb">背景</label>
          <select class="mini-select" data-role="bg">
            ${BG_OPTIONS.map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}
          </select>
          <label class="lb">缩放</label>
          <input type="range" data-role="zoom" min="0.2" max="4" step="0.05" value="1">
          <span class="val" data-role="zoomv">1.00×</span>
          <button class="btn sm ghost" data-act="reset" title="复位视图">↺</button>
          <button class="btn sm ghost" data-act="shot" title="截图">◉</button>
        </div>
        <div class="anim-stage" data-role="stage">
          <div class="anim-canvas-host" data-role="canvas"></div>
          <div class="anim-pane-label left">原始</div>
          ${info.hasNew ? '<div class="anim-pane-label right">换皮后</div><div class="anim-divider"></div>' : ''}
          <div class="anim-loading" data-role="loading"><div class="spin"></div><span>读取骨架与图集…</span></div>
          <div class="anim-error" data-role="error" hidden></div>
        </div>
        <div class="anim-bar" data-role="animbar"></div>
        <div class="anim-timeline">
          <span data-role="tcur">0.00s</span>
          <input type="range" data-role="scrub" min="0" max="1" step="0.001" value="0">
          <span data-role="tmax">0.00s</span>
          <label class="loop"><input type="checkbox" data-role="loop" checked>循环</label>
        </div>
        <div class="anim-picker" data-role="picker" hidden>
          <div class="anim-picker-head">
            <b>全部动作</b>
            <input type="text" data-role="animsearch" placeholder="搜索动作名 / 中文…">
            <button class="mini-btn" data-role="pickerclose">×</button>
          </div>
          <div class="anim-picker-list" data-role="pickerlist"></div>
        </div>
      </div>`;
    return host;
  }

  async function mount(host, info, opts) {
    destroy();
    opts = opts || {};
    buildDom(host, info);
    const root = host;
    const q = (role) => root.querySelector(`[data-role="${role}"]`);
    const stage = q('stage');
    const canvasHost = q('canvas');

    let app = null, world = null, sA = null, sB = null;
    let dataA = null, dataB = null;
    let animName = '', animDur = 0, skinName = '';
    let loop = true, playing = true, speed = 1, t = 0;
    let zoom = 1, panX = 0, panY = 0, baseScale = 1;
    let dragging = null;

    const state = {
      host, ro: null,
      get app() { return app; },
    };

    function showError(msg) {
      const el = q('error');
      q('loading').hidden = true;
      el.hidden = false;
      el.textContent = msg;
    }

    function setBg(value) {
      stage.style.background = value === 'checker' ? CHECKER : value;
      stage.style.backgroundSize = value === 'checker' ? '' : 'auto';
    }

    try {
      const { dataA: da, dataB: db } = await loadRig(info);
      dataA = da; dataB = db;

      const rect = stage.getBoundingClientRect();
      app = new PIXI.Application({
        width: Math.max(320, rect.width),
        height: Math.max(240, rect.height),
        backgroundColor: 0x000000,
        backgroundAlpha: 0,
        antialias: true,
        resolution: Math.min(2, window.devicePixelRatio || 1),
        autoDensity: true,
      });
      canvasHost.appendChild(app.view);
      world = new PIXI.Container();
      app.stage.addChild(world);

      sA = new PIXI.spine.Spine(dataA);
      sA.autoUpdate = false;
      sA.state.data.defaultMix = 0.12;
      world.addChild(sA);

      if (dataB) {
        sB = new PIXI.spine.Spine(dataB);
        sB.autoUpdate = false;
        sB.state.data.defaultMix = 0.12;
        world.addChild(sB);
      }

      fillAnimations();
      fillSkins();
      pickDefaultAnim(opts.anim);
      const firstSkin = q('skin').value;
      if (firstSkin) skinName = firstSkin;
      if (opts.skin && Array.from(q('skin').options).some((o) => o.value === opts.skin)) {
        skinName = opts.skin;
        q('skin').value = opts.skin;
      }
      applySkin(skinName, true);
      startAnim(animName, true);
      fitView();
      bindInput();
      setBg('checker');
      updatePlayBtn();
      renderAnimBar();

      app.ticker.add(tick);
      const ro = new ResizeObserver(() => onResize());
      ro.observe(stage);
      state.ro = ro;
      q('loading').hidden = true;
    } catch (e) {
      console.error(e);
      showError('加载失败：\n' + (e && e.message ? e.message : e));
    }

    /* ---------------- 动画 / 皮肤 ---------------- */

    function animationList() {
      return (dataA.animations || []).map((a) => ({ name: a.name, duration: a.duration }));
    }

    function fillAnimations() {
      const sel = q('anim');
      sel.innerHTML = '';
      const list = animationList();
      if (!list.length) {
        const o = document.createElement('option');
        o.textContent = '（无动画）';
        sel.appendChild(o);
        return;
      }
      for (const a of list) {
        const o = document.createElement('option');
        o.value = a.name;
        const cn = cnForAnim(a.name);
        o.textContent = a.name + (cn ? ' · ' + cn : '');
        sel.appendChild(o);
      }
      sel.onchange = () => {
        startAnim(sel.value, true);
        playing = true;
        updatePlayBtn();
        rememberAnim(sel.value);
      };
    }

    function pickDefaultAnim(preferred) {
      const names = animationList().map((a) => a.name);
      let pick = '';
      if (preferred) {
        pick = names.find((n) => n === preferred) ||
          names.find((n) => n.toLowerCase() === String(preferred).toLowerCase()) || '';
      }
      if (!pick) {
        const prefer = ['idle', 'stand', '00_idle', 'wait', 'loop'];
        for (const p of prefer) {
          const hit = names.find((n) => n.toLowerCase() === p);
          if (hit) { pick = hit; break; }
        }
      }
      if (!pick) {
        const partial = names.find((n) => /idle|stand|wait/i.test(n));
        pick = partial || names[0] || '';
      }
      animName = pick || '';
      if (pick) q('anim').value = pick;
    }

    function fillSkins() {
      const sel = q('skin');
      sel.innerHTML = '';
      const list = (dataA.skins || []).filter(Boolean).map((s) => s.name);
      if (!list.length) list.push('default');
      for (const n of list) {
        const o = document.createElement('option');
        o.value = n;
        o.textContent = n;
        sel.appendChild(o);
      }
      if (list.includes('default')) sel.value = 'default';
      sel.onchange = () => {
        applySkin(sel.value, false);
        startAnim(animName, true);
        playing = true;
        updatePlayBtn();
        if (opts.onSkin) opts.onSkin(sel.value);
      };
    }

    function rememberAnim(name) {
      try { if (name && opts.onAnim) opts.onAnim(name); } catch (e) {}
    }

    function startAnim(name, resetTime) {
      if (!name || !dataA) return;
      animName = name;
      markAnimChip(name);      const a = animationList().find((x) => x.name === name);
      animDur = a ? a.duration : 0;
      sA.state.setAnimation(0, name, loop);
      if (sB) sB.state.setAnimation(0, name, loop);
      if (resetTime) t = 0;
      sA.update(0.0001);
      if (sB) sB.update(0.0001);
      q('scrub').max = String(Math.max(0.001, animDur));
      q('scrub').value = '0';
      q('tmax').textContent = animDur.toFixed(2) + 's';
      updateTimeLabel();
    }

    function applySkin(name, silent) {
      const target = name || 'default';
      skinName = target;
      for (const sp of [sA, sB]) {
        if (!sp) continue;
        let applied = false;
        try {
          const skin = sp.skeleton.data.findSkin(target);
          if (skin) { sp.skeleton.setSkin(skin); applied = true; }
        } catch (e) { applied = false; }
        if (!applied) {
          try { sp.skeleton.setSkin(null); } catch (e2) {}
        }
        try { sp.skeleton.setSlotsToSetupPose(); } catch (e3) {}
        try { sp.update(0); } catch (e4) {}
      }
      if (!silent) {
        const sel = q('skin');
        if (sel && sel.value !== skinName) sel.value = skinName;
      }
    }

    /* ---------------- 播放 ---------------- */

    function tick() {
      if (!playing) return;
      const dt = Math.min((app.ticker.deltaMS || 16.7) / 1000, 0.06) * speed;
      sA.update(dt);
      if (sB) sB.update(dt);
      t += dt;
      if (animDur > 0 && t > animDur) {
        if (loop) t = t % animDur;
        else { t = animDur; playing = false; updatePlayBtn(); }
      }
      updateTimeLabel();
    }

    function updateTimeLabel() {
      q('tcur').textContent = t.toFixed(2) + 's';
      const sc = q('scrub');
      if (document.activeElement !== sc) sc.value = String(Math.min(t, parseFloat(sc.max) || 1));
    }

    function updatePlayBtn() {
      const btn = root.querySelector('[data-act="play"]');
      if (btn) btn.textContent = playing ? '暂停' : '播放';
    }

    function step(dir) {
      playing = false;
      updatePlayBtn();
      const target = Math.max(0, Math.min(animDur, t + dir / 30));
      seekTo(target);
    }

    function seekTo(target) {
      t = target;
      sA.state.setAnimation(0, animName, loop);
      if (sB) sB.state.setAnimation(0, animName, loop);
      if (target > 0) {
        sA.update(target);
        if (sB) sB.update(target);
      } else {
        sA.update(0.0001);
        if (sB) sB.update(0.0001);
      }
      updateTimeLabel();
    }

    /* ---------------- 视图 ---------------- */

    function fitView() {
      zoom = 1; panX = 0; panY = 0;
      q('zoom').value = '1';
      q('zoomv').textContent = '1.00×';
      layout();
    }

    function layout() {
      if (!app || !sA || !world) return;
      const W = app.screen.width;
      const H = app.screen.height;
      sA.update(0);
      if (sB) sB.update(0);

      let b = sA.getLocalBounds();
      if (!(b.width > 1) || !(b.height > 1)) {
        const dw = (dataA && dataA.width) || 100;
        const dh = (dataA && dataA.height) || 100;
        b = {
          x: (dataA && typeof dataA.x === 'number') ? dataA.x : -dw / 2,
          y: (dataA && typeof dataA.y === 'number') ? dataA.y : -dh,
          width: dw, height: dh,
        };
      }
      const bw = Math.max(1, b.width);
      const bh = Math.max(1, b.height);
      const halfW = sB ? W / 2 : W;
      baseScale = Math.min((halfW - 50) / bw, (H - 52) / bh);

      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const sc = baseScale;

      const place = (sp, centerX) => {
        if (!sp) return;
        sp.scale.set(sc);
        sp.x = centerX - cx * sc;
        sp.y = H / 2 - cy * sc;
      };
      place(sA, sB ? W * 0.25 : W * 0.5);
      place(sB, W * 0.75);

      world.scale.set(zoom);
      world.position.set(W / 2 * (1 - zoom) + panX, H / 2 * (1 - zoom) + panY);
    }

    function onResize() {
      if (!app) return;
      const rect = stage.getBoundingClientRect();
      app.renderer.resize(Math.max(320, rect.width), Math.max(240, rect.height));
      layout();
    }

    /* ---------------- 交互 ---------------- */

    function bindInput() {
      stage.addEventListener('wheel', (e) => {
        e.preventDefault();
        const k = Math.exp(-e.deltaY * 0.0012);
        zoom = Math.min(5, Math.max(0.15, zoom * k));
        q('zoom').value = String(zoom);
        q('zoomv').textContent = zoom.toFixed(2) + '×';
        layout();
      }, { passive: false });

      stage.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        dragging = { x: e.clientX, y: e.clientY, px: panX, py: panY };
        stage.classList.add('dragging');
        try { stage.setPointerCapture(e.pointerId); } catch (err) {}
      });
      stage.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        panX = dragging.px + (e.clientX - dragging.x);
        panY = dragging.py + (e.clientY - dragging.y);
        layout();
      });
      const end = () => { dragging = null; stage.classList.remove('dragging'); };
      stage.addEventListener('pointerup', end);
      stage.addEventListener('pointercancel', end);
      stage.addEventListener('dblclick', fitView);

      root.querySelector('[data-act="play"]').onclick = () => {
        playing = !playing;
        updatePlayBtn();
      };
      root.querySelector('[data-act="prev"]').onclick = () => step(-1);
      root.querySelector('[data-act="next"]').onclick = () => step(1);
      root.querySelector('[data-act="reset"]').onclick = fitView;
      root.querySelector('[data-act="shot"]').onclick = exportShot;
      const pc = q('pickerclose');
      if (pc) pc.onclick = closePicker;

      q('speed').oninput = (e) => {
        speed = parseFloat(e.target.value) || 1;
        q('speedv').textContent = speed.toFixed(2) + '×';
      };
      q('zoom').oninput = (e) => {
        zoom = parseFloat(e.target.value) || 1;
        q('zoomv').textContent = zoom.toFixed(2) + '×';
        layout();
      };
      q('bg').onchange = (e) => setBg(e.target.value);
      q('loop').onchange = (e) => {
        loop = e.target.checked;
        startAnim(animName, false);
      };
      q('scrub').oninput = (e) => {
        playing = false;
        updatePlayBtn();
        seekTo(parseFloat(e.target.value) || 0);
      };

      root.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { closePicker(); return; }
        if (e.code === 'Space') { e.preventDefault(); playing = !playing; updatePlayBtn(); }
        else if (e.code === 'ArrowLeft') { e.preventDefault(); step(-1); }
        else if (e.code === 'ArrowRight') { e.preventDefault(); step(1); }
      });
    }

    function exportShot() {
      if (!app) return;
      try {
        const src = app.renderer.extract.canvas(app.stage);
        const a = document.createElement('a');
        a.href = src.toDataURL('image/png');
        a.download = (info.displayName || info.job) + '_' + t.toFixed(2) + 's.png';
        a.click();
      } catch (e) {
        showError('截图失败：' + e.message);
      }
    }

    function renderAnimBar() {
      const bar = q('animbar');
      const list = animationList();
      if (!list.length) {
        bar.innerHTML = '<span class="anim-empty">这套骨架没有动画，只能看静态姿势</span>';
        return;
      }

      let common = [];
      const used = new Set();
      for (const key of COMMON_ANIM) {
        const cands = list.filter((a) => !used.has(a.name) && a.name.toLowerCase().includes(key));
        if (!cands.length) continue;
        cands.sort((a, b) => {
          const score = (x) => (/_loop$/.test(x.name) ? 0 : /_start$|_end$/.test(x.name) ? 2 : 1);
          return score(a) - score(b) || a.name.length - b.name.length;
        });
        const pick = cands[0];
        used.add(pick.name);
        common.push(pick);
        if (common.length >= 7) break;
      }
      if (common.length < 7) {
        for (const a of list) {
          if (used.has(a.name)) continue;
          common.push(a);
          used.add(a.name);
          if (common.length >= 7) break;
        }
      }

      bar.innerHTML = '<span class="anim-head">常用动作</span>' +
        `<button class="anim-chip more" data-more="1">全部 ${list.length} 个动作 →</button>` +
        common.map((a) => animChipHtml(a)).join('');

      bar.querySelectorAll('.anim-chip[data-anim]').forEach((btn) => {
        btn.onclick = () => {
          startAnim(btn.dataset.anim, true);
          q('anim').value = btn.dataset.anim;
          playing = true;
          updatePlayBtn();
          rememberAnim(btn.dataset.anim);
        };
      });
      const more = bar.querySelector('[data-more]');
      if (more) more.onclick = openPicker;
      markAnimChip(animName);
    }

    function animChipHtml(a) {
      const cn = cnForAnim(a.name);
      return `<button class="anim-chip" data-anim="${esc(a.name)}" title="${esc(a.name)} · ${Number(a.duration).toFixed(2)}s">` +
        `<b>${esc(shortAnimName(a.name))}</b>${cn ? `<i>${cn}</i>` : ''}<em>${Number(a.duration).toFixed(2)}s</em></button>`;
    }

    function openPicker() {
      const picker = q('picker');
      const listEl = q('pickerlist');
      const search = q('animsearch');
      const all = animationList();
      const draw = () => {
        const kw = (search.value || '').trim().toLowerCase();
        const rows = all.filter((a) => !kw || (a.name + ' ' + cnForAnim(a.name)).toLowerCase().includes(kw));
        listEl.innerHTML = rows.length ? rows.map((a) => {
          const cn = cnForAnim(a.name);
          return `<button class="anim-pick-row ${a.name === animName ? 'on' : ''}" data-anim="${esc(a.name)}">
            <span class="ap-name">${esc(a.name)}</span>
            ${cn ? `<span class="ap-cn">${cn}</span>` : ''}
            <span class="ap-time">${Number(a.duration).toFixed(2)}s</span>
          </button>`;
        }).join('') : '<div class="anim-empty">没有匹配的动作</div>';
        listEl.querySelectorAll('.anim-pick-row').forEach((btn) => {
          btn.onclick = () => {
            startAnim(btn.dataset.anim, true);
            q('anim').value = btn.dataset.anim;
            playing = true;
            updatePlayBtn();
            rememberAnim(btn.dataset.anim);
            closePicker();
          };
        });
      };
      search.value = '';
      draw();
      search.oninput = draw;
      picker.hidden = false;
      setTimeout(() => search.focus(), 30);
    }

    function closePicker() {
      const p = q('picker');
      if (p) p.hidden = true;
    }

    function markAnimChip(name) {
      root.querySelectorAll('.anim-chip').forEach((b) => {
        b.classList.toggle('on', b.dataset.anim === name);
      });
    }

    const controller = {
      destroy,
      setSkin(name) {
        if (!dataA) return;
        const exists = (dataA.skins || []).some((s) => s.name === name);
        if (exists) {
          q('skin').value = name;
          applySkin(name, true);
          startAnim(animName, true);
        }
      },
      play() { playing = true; updatePlayBtn(); },
      pause() { playing = false; updatePlayBtn(); },
      get skin() { return skinName; },
      get animation() { return animName; },
      get ready() { return !!app; },
    };

    ctx = state;
    if (opts.onReady) opts.onReady(controller);
    return controller;
  }

  window.AnimView = { mount, destroy };
})();
