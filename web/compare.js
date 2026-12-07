/* ============================================================
   动画对比 —— 左右两个 Spine 实例，共用一套 skeleton 数据源
   左：原始图集   右：换皮后图集
   同一个 ticker 推进，所以动画天然同步
   ============================================================ */

const PXC = () => window.PIXI.spine.core;
const $ = (s) => document.querySelector(s);
// 顶层也要一个转义函数（boot 里那个是局部的，外面取不到）
const escHTML = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const params = new URLSearchParams(location.search);
const JOB = params.get('job') || '';
const VARIANT_NEW = 'new';

let app = null;
let sA = null;          // 原图
let sB = null;          // 换皮后
let dataA = null;
let dataB = null;

let animName = '';
let animDur = 0;
let skinName = 'default';
let loop = true;
let playing = true;
let speed = 1;
let t = 0;              // 当前动画时间（秒）

let zoom = 1;
let panX = 0;
let panY = 0;
let baseScale = 1;

/* ---------------- 工具 ---------------- */

function showError(msg) {
  $('#loading').hidden = true;
  const el = $('#error');
  el.hidden = false;
  el.textContent = msg;
}

function hideLoading() {
  $('#loading').hidden = true;
}

async function api(url) {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}

/** 等所有图集页贴图真正解码完，否则渲染出来是纯黑剪影 */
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

/* ---------------- 加载 ---------------- */

async function boot() {
  if (!JOB) return showError('缺少 job 参数。请从主界面的任务结果里点「动画对比」进入。');

  $('#loadingText').textContent = '读取资产信息…';
  const info = await api('/api/rig?job=' + encodeURIComponent(JOB));

  const skelName = info.skel || info.json;
  if (!skelName) return showError('这套资产没有 .skel / .json，无法播放动画。');

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  $('#assetName').textContent = info.displayName || info.asset.name || info.asset.key;
  const bits = [`<span class="src">${esc(info.skel || info.json || '—')}</span>`];
  if (info.spineVersion) bits.push('Spine ' + esc(info.spineVersion));
  if (info.processed) bits.push(`${info.processed}${info.totalRegions ? '/' + info.totalRegions : ''} 块`);
  if (info.engine) bits.push(info.engine === 'comfy' ? 'ComfyUI' : '本地材质');
  if (info.asset.group) bits.push(esc(info.asset.group));
  $('#assetMeta').innerHTML = bits.join('<span class="dot">·</span>');

  const base = `/rig/${encodeURIComponent(JOB)}/`;
  const isJson = /\.json$/i.test(skelName);

  $('#loadingText').textContent = '读取骨架与图集文本…';
  const [skelRaw, atlasText] = await Promise.all([
    fetch(base + 'orig/' + encodeURIComponent(skelName)).then((r) => {
      if (!r.ok) throw new Error('骨架读取失败：' + skelName);
      return isJson ? r.json() : r.arrayBuffer();
    }),
    fetch(base + 'orig/' + encodeURIComponent(info.atlas)).then((r) => {
      if (!r.ok) throw new Error('图集读取失败：' + info.atlas);
      return r.text();
    }),
  ]);

  // Spine 3.8 导出的 json 把 skins 写成对象 {"gray": {...}}，
  // 而 pixi-spine 用 data.skins.length 遍历（按 3.7 的数组格式），
  // 对象没有 length 就会一个皮肤都不加载、整个角色空白。
  // 这里在解析前把它转成 3.7 的数组格式：[{name, attachments}]
  const normalizeSkins = (src) => {
    if (!src || typeof src !== 'object') return src;
    const sk = src.skins;
    if (sk && typeof sk === 'object' && !Array.isArray(sk)) {
      src.skins = Object.keys(sk).map((name) => {
        const v = sk[name] || {};
        // 3.8 里皮肤值是 {slot: {attachment: {...}}}，正好对应 3.7 的 attachments
        return { name: name, attachments: v.attachments || v };
      });
    }
    return src;
  };

  const readData = (atlas, src) => {
    const loader = new (PXC().AtlasAttachmentLoader)(atlas);
    if (isJson) {
      return new (PXC().SkeletonJson)(loader).readSkeletonData(normalizeSkins(src));
    }
    // 每次都要新的 Uint8Array，readSkeletonData 会消耗 position
    return new (PXC().SkeletonBinary)(loader).readSkeletonData(new Uint8Array(src));
  };

  const buildAtlas = (variant) => new Promise((resolve, reject) => {
    try {
      new (PXC().TextureAtlas)(
        atlasText,
        (line, cb) => cb(PIXI.BaseTexture.from(base + variant + '/' + encodeURIComponent(line))),
        (a) => (a ? resolve(a) : reject(new Error('图集页图片加载失败：' + variant)))
      );
    } catch (e) { reject(e); }
  });

  $('#loadingText').textContent = '解析原始骨架…';
  const atlasA = await buildAtlas('orig');
  await waitPages(atlasA);
  dataA = readData(atlasA, skelRaw);

  if (info.hasNew) {
    $('#loadingText').textContent = '解析换皮后骨架…';
    const atlasB = await buildAtlas(VARIANT_NEW);
    await waitPages(atlasB);
    dataB = readData(atlasB, skelRaw);
  } else {
    const rl = $('#rightLabel');
    rl.textContent = '换皮图未生成';
    rl.classList.add('off');
  }

  $('#loadingText').textContent = '构建场景…';
  buildScene();
  hideLoading();
}

/* ---------------- 场景 ---------------- */

function buildScene() {
  const host = $('#stage');
  const rect = host.getBoundingClientRect();

  app = new PIXI.Application({
    width: Math.max(320, rect.width),
    height: Math.max(240, rect.height),
    backgroundColor: 0x0b0e12,
    backgroundAlpha: 0,
    antialias: true,
    resolution: window.devicePixelRatio || 1,
    autoDensity: true,
  });
  host.appendChild(app.view);

  sA = new PIXI.spine.Spine(dataA);
  sA.autoUpdate = false;
  sA.state.data.defaultMix = 0.15;
  app.stage.addChild(sA);

  if (dataB) {
    sB = new PIXI.spine.Spine(dataB);
    sB.autoUpdate = false;
    sB.state.data.defaultMix = 0.15;
    app.stage.addChild(sB);
  }

  fillAnimSelect();
  fillSkinSelect();
  pickDefaultAnim();
  // 皮肤要用下拉里的实际首项：很多 3.8 资产只有专属皮肤（如 gray），
  // 根本没有 'default'，写死 'default' 会找不到皮肤，整个角色变空
  const firstSkin = $('#skinSelect') && $('#skinSelect').value;
  if (firstSkin) skinName = firstSkin;
  applySkin(skinName, true);
  startAnim(animName, true);
  fitView();
  bindInput();
  updatePlayBtn();

  app.ticker.add(tick);
  window.addEventListener('resize', onResize);
}

function fillAnimSelect() {
  const sel = $('#animSelect');
  sel.innerHTML = '';
  const list = (dataA.animations || []).map((a) => ({ name: a.name, duration: a.duration }));
  if (!list.length) {
    const o = document.createElement('option');
    o.textContent = '（无动画）';
    sel.appendChild(o);
    showError('这套骨架没有任何动画，只能显示静态姿势。');
    renderAnimBar([]);
    return;
  }
  for (const a of list) {
    const o = document.createElement('option');
    o.value = a.name;
    o.textContent = `${a.name}  (${a.duration.toFixed(2)}s)`;
    sel.appendChild(o);
  }
  sel.onchange = () => {
    startAnim(sel.value, false);
    updatePlayBtn(true);
  };
  renderAnimBar(list);
}

/* 常见动作名的中文标注，没有对应就只显示原名 */
const ANIM_CN = {
  idle: '待机',
  stand: '站立',
  wait: '等待',
  walk: '走',
  run: '跑',
  jump: '跳',
  attack: '攻击',
  atk: '攻击',
  magicattack: '魔法攻击',
  skill: '技能',
  death: '死亡',
  die: '死亡',
  gotattack: '受击',
  hit: '受击',
  hurt: '受伤',
  fly: '飞行',
  spawn: '出场',
  win: '胜利',
  lose: '失败',
};

/** 动画罗列条：把该骨架所有动作平铺成按钮，点一下就切过去 */
function renderAnimBar(list) {
  const bar = $('#animBar');
  if (!bar) return;
  if (!list.length) {
    bar.innerHTML = '<span class="anim-empty">这套骨架没有动画</span>';
    return;
  }
  bar.innerHTML =
    '<span class="anim-head">动作 ' + list.length + '</span>' +
    list
      .map((a) => {
        const cn = ANIM_CN[String(a.name).toLowerCase()] || '';
        return (
          '<button class="anim-chip" data-anim="' +
          escHTML(a.name) +
          '" title="' +
          escHTML(a.name) +
          ' · ' +
          Number(a.duration).toFixed(2) +
          's">' +
          '<b>' +
          escHTML(a.name) +
          '</b>' +
          (cn ? '<i>' + cn + '</i>' : '') +
          '<em>' +
          Number(a.duration).toFixed(2) +
          's</em>' +
          '</button>'
        );
      })
      .join('');

  bar.querySelectorAll('.anim-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.anim;
      startAnim(name, false);
      updatePlayBtn(true);
      markAnimChip(name);
    });
  });
  markAnimChip(animName);
}

function markAnimChip(name) {
  const bar = $('#animBar');
  if (!bar) return;
  bar.querySelectorAll('.anim-chip').forEach((b) => {
    b.classList.toggle('on', b.dataset.anim === name);
  });
}

function fillSkinSelect() {
  const sel = $('#skinSelect');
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
    updatePlayBtn(true);
  };
}

function pickDefaultAnim() {
  const names = (dataA.animations || []).map((a) => a.name);
  const prefer = ['idle', 'stand', '00_idle', 'wait', 'loop'];
  let pick = '';
  for (const p of prefer) {
    const hit = names.find((n) => n.toLowerCase() === p);
    if (hit) { pick = hit; break; }
  }
  if (!pick) {
    const partial = names.find((n) => /idle|stand|wait/i.test(n));
    pick = partial || names[0] || '';
  }
  animName = pick || '';
  const sel = $('#animSelect');
  if (pick) sel.value = pick;
}

/* ---------------- 播放控制 ---------------- */

function startAnim(name, resetTime) {
  if (!name || !dataA) return;
  animName = name;
  markAnimChip(name);
  const a = (dataA.animations || []).find((x) => x.name === name);
  animDur = a ? a.duration : 0;

  sA.state.setAnimation(0, name, loop);
  if (sB) sB.state.setAnimation(0, name, loop);

  if (resetTime) t = 0;
  // 立即推进一次，让第一帧就位
  sA.update(0.0001);
  if (sB) sB.update(0.0001);

  $('#scrub').max = String(Math.max(0.001, animDur));
  $('#scrub').value = '0';
  $('#tMax').textContent = animDur.toFixed(2) + 's';
  updateTimeLabel();
}

function applySkin(name, silent) {
  const target = name || 'default';
  skinName = target;
  for (const sp of [sA, sB]) {
    if (!sp) continue;
    let applied = false;
    try {
      // 不能靠 setSkinByName 的返回值判断（pixi-spine 可能不返回），
      // 先用 findSkin 确认皮肤真的存在
      const skin = sp.skeleton.data.findSkin(target);
      if (skin) {
        sp.skeleton.setSkin(skin);
        applied = true;
      }
    } catch (e) {
      applied = false;
    }
    if (!applied) {
      // 退回默认皮肤（可能为 null，表示用 setup pose 自带的附件）
      try { sp.skeleton.setSkin(null); } catch (e2) {}
    }
    sp.skeleton.setSlotsToSetupPose();
    try { sp.update(0); } catch (e3) {}
  }
  if (!silent) {
    const sel = $('#skinSelect');
    if (sel && sel.value !== skinName) sel.value = skinName;
  }
}

function tick() {
  if (!playing) return;
  const dtRaw = (app.ticker.deltaMS || 16.7) / 1000;
  const dt = Math.min(dtRaw, 0.06) * speed;

  sA.update(dt);
  if (sB) sB.update(dt);

  t += dt;
  if (animDur > 0) {
    if (t > animDur) {
      if (loop) {
        t = t % animDur;
      } else {
        t = animDur;
        playing = false;
        updatePlayBtn();
      }
    }
  }
  updateTimeLabel();
}

function updateTimeLabel() {
  $('#tCur').textContent = t.toFixed(2) + 's';
  const sc = $('#scrub');
  if (document.activeElement !== sc) sc.value = String(Math.min(t, parseFloat(sc.max) || 1));
}

function updatePlayBtn(force) {
  const b = $('#btnPlay');
  b.textContent = playing ? '暂停' : '播放';
  if (force !== undefined) b.dataset.force = String(force);
}

/* ---------------- 视图 ---------------- */

function fitView() {
  zoom = 1;
  panX = 0;
  panY = 0;
  layout();
}

function layout() {
  if (!app || !sA) return;
  const W = app.screen.width;
  const H = app.screen.height;

  // 不要用 setToSetupPose()：3.8 资产的附件全在皮肤和动画里，
  // setup pose 一清空就一个附件都没有，getLocalBounds() 返回 0，
  // 下面算出的缩放会变成天文数字，角色直接飞出画面。
  sA.update(0);
  let b = sA.getLocalBounds();
  if (!(b.width > 1) || !(b.height > 1)) {
    // 骨架还没挂上附件，退回 json 里声明的骨架尺寸
    const dw = (dataA && dataA.width) || 100;
    const dh = (dataA && dataA.height) || 100;
    b = {
      x: (dataA && typeof dataA.x === 'number') ? dataA.x : -dw / 2,
      y: (dataA && typeof dataA.y === 'number') ? dataA.y : -dh,
      width: dw,
      height: dh,
    };
  }
  const bw = Math.max(1, b.width);
  const bh = Math.max(1, b.height);

  const halfW = sB ? W / 2 : W;
  baseScale = Math.min((halfW - 56) / bw, (H - 56) / bh);

  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const sc = baseScale * zoom;

  const place = (sp, centerX) => {
    if (!sp) return;
    sp.scale.set(sc);
    sp.x = centerX - cx * sc + panX;
    sp.y = H / 2 - cy * sc + panY;
  };

  place(sA, sB ? W * 0.25 : W * 0.5);
  place(sB, W * 0.75);
}

function onResize() {
  if (!app) return;
  const rect = $('#stage').getBoundingClientRect();
  app.renderer.resize(Math.max(320, rect.width), Math.max(240, rect.height));
  layout();
}

/* ---------------- 交互 ---------------- */

function bindInput() {
  const host = $('#stage');

  host.addEventListener('wheel', (e) => {
    e.preventDefault();
    const k = Math.exp(-e.deltaY * 0.0012);
    zoom = Math.min(5, Math.max(0.15, zoom * k));
    layout();
  }, { passive: false });

  let drag = null;
  host.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, px: panX, py: panY };
    host.classList.add('grabbing');
    try { host.setPointerCapture(e.pointerId); } catch (err) {}
  });
  host.addEventListener('pointermove', (e) => {
    if (!drag) return;
    panX = drag.px + (e.clientX - drag.x);
    panY = drag.py + (e.clientY - drag.y);
    layout();
  });
  const endDrag = () => { drag = null; host.classList.remove('grabbing'); };
  host.addEventListener('pointerup', endDrag);
  host.addEventListener('pointercancel', endDrag);

  host.addEventListener('dblclick', fitView);

  $('#btnPlay').onclick = () => {
    playing = !playing;
    updatePlayBtn();
  };

  $('#btnPrev').onclick = () => step(-1);
  $('#btnNext').onclick = () => step(1);

  $('#btnReset').onclick = fitView;

  $('#speedSelect').onchange = (e) => { speed = parseFloat(e.target.value) || 1; };

  $('#chkLoop').onchange = (e) => {
    loop = e.target.checked;
    startAnim(animName, false);
  };

  $('#scrub').oninput = (e) => {
    const target = parseFloat(e.target.value) || 0;
    playing = false;
    updatePlayBtn();
    seekTo(target);
  };

  $('#btnShot').onclick = exportShot;

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space') {
      e.preventDefault();
      playing = !playing;
      updatePlayBtn();
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      step(-1);
    } else if (e.code === 'ArrowRight') {
      e.preventDefault();
      step(1);
    } else if (e.code === 'KeyR') {
      fitView();
    }
  });
}

function step(dir) {
  playing = false;
  updatePlayBtn();
  const dt = dir / 30;
  // 用时间轴跳转比 update 更稳，避免累积误差
  const target = Math.max(0, Math.min(animDur, t + dt));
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

function exportShot() {
  if (!app) return;
  try {
    const src = app.renderer.extract.canvas(app.stage);
    const url = src.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `${JOB}_compare_${t.toFixed(2)}s.png`;
    a.click();
  } catch (e) {
    showError('导出失败：' + (e && e.message ? e.message : e));
  }
}

/* ---------------- 启动 ---------------- */

boot().catch((e) => {
  console.error(e);
  showError('加载失败：\n' + (e && e.message ? e.message : e) +
    '\n\n检查：任务是否已完成？资产是否带 .skel？控制台是否有 404？');
});
