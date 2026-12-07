/* ============================================================
   Spine Reskin Studio · 主界面
   资产库 -> 换装文件 -> 成品 -> 部件 / 动画
   ============================================================ */

const Studio = (() => {
  'use strict';

  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const qs = (obj) => Object.keys(obj).filter((k) => obj[k] !== undefined && obj[k] !== null)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(obj[k])).join('&');

  const GROUP_LABEL = {
    head: '头部', body: '身体', weapon: '武器', fx: '特效', other: '其他',
  };
  const SKIN_LABEL = { '': '默认', B: 'B 套', C: 'C 套', Z: 'Z 套', r: 'r 套', sr: 'sr 套', n: 'n 套' };

  let askResolver = null;

  const hooks = { onView: null, onDocs: null, onToast: null };

  const state = {
    view: 'studio',
    doc: null, docId: '',
    assets: [], groups: [], root: '',
    productsAll: [], products: [],
    config: null, gemini: null, engines: null,
    engine: 'mock',
    presets: [], styles: {},
    preset: '', style: '', pad: 0,
    assetPreset: '', assetStyle: '',
    currentKey: '', asset: null, payload: null,
    prompts: {}, promptTimer: null, promptOrigins: {},
    productId: null, product: null, productRegions: new Set(), productPrompts: {},
    selected: new Set(), focus: null,
    mode: 'parts',
    skin: '', group: '', search: '',
    libSearch: '', libGroup: '',
    hasAnim: false,
    job: null, pollTimer: null, pollFail: 0,
    lastLogCount: 0,
    anim: null, animLoading: false, activeAnim: '',
    stageZoom: 1, stagePanX: 0, stagePanY: 0,
    draggingStage: null,
    suggestCache: {},
  };

  /* ============================================================
     基础
     ============================================================ */

  async function api(url, opts) {
    const r = await fetch(url, opts);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.ok === false) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  }

  function postJSON(url, body) {
    return api(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
  }

  let toastTimer = null;
  function toast(msg, kind = '', ms = 2600) {
    if (hooks.onToast) { hooks.onToast(msg, kind === 'err'); return; }
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  function fmtNum(n) { return Number(n || 0).toLocaleString('zh-CN'); }
  function fmtDate(s) {
    if (!s) return '';
    const d = new Date(s);
    if (isNaN(d.getTime())) return '';
    const p = (x) => String(x).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function partIndexFromIndex(idx) {
    if (!state.payload) return 0;
    return idx;
  }
  // 成品图会原地覆盖；URL 必须带成品版本号，否则浏览器会继续用 10 分钟前的缓存。
  function productStamp(p) {
    if (!p) return '';
    const w = p.work || {};
    const vals = [w.revision, w.finishedAt, w.finished_at, w.edgeRepairedAt, w.edge_repaired_at,
      w.alphaRepairedAt, w.alpha_repaired_at, w.processed]
      .map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0);
    const t = vals.length ? Math.max.apply(null, vals) : (p.updatedAt || p.id || '');
    return encodeURIComponent(String(t));
  }
  function regionUrl(region, variant, size) {
    if (variant === 'new' && state.productId) {
      return '/media/part?' + qs({ job: state.productId, i: region.index, v: 'new', t: productStamp(state.product), size: size || 512 });
    }
    return '/media/part?' + qs({ key: state.currentKey, i: region.index, v: 'orig', size: size || 512 });
  }
  function assetThumbUrl(key, _size) {
    const ps = (state.productsAll || [])
      .filter((p) => p.source && p.source.key === key && p.status === 'done')
      .sort((a, b) => ((b.work && (b.work.finishedAt || b.work.finished_at)) || 0) - ((a.work && (a.work.finishedAt || a.work.finished_at)) || 0));
    if (ps.length) return `/media/libthumb?id=${encodeURIComponent(ps[0].id)}&v=${productStamp(ps[0]) || '2'}`;
    return '/media/assetthumb?' + qs({ key });
  }

  function assetFallbackUrl(key) {
    return '/media/assetthumb?' + qs({ key });
  }

  /* ============================================================
     启动
     ============================================================ */

  let booted = false;
  function rememberAnim(name) {
    state.activeAnim = name || '';
    try {
      if (name) sessionStorage.setItem('spine.activeAnim', name);
      else sessionStorage.removeItem('spine.activeAnim');
    } catch (e) {}
  }
  async function boot() {
    if (booted) return;
    booted = true;
    try { state.activeAnim = sessionStorage.getItem('spine.activeAnim') || ''; } catch (e) {}
    try {
      const [cfg, engines, lib] = await Promise.all([
        api('/api/config'),
        api('/api/engines'),
        api('/api/library'),
      ]);
      state.config = cfg;
      state.gemini = cfg.gemini || {};
      state.presets = cfg.presets || [];
      state.styles = cfg.styles || {};
      state.engines = engines;
      state.engine = (cfg.config && cfg.config.active_engine) || 'mock';
      state.preset = state.presets[0] || '';
      state.style = state.styles[state.preset] || '';
      state.pad = 0;
      state.productsAll = lib.items || [];
      updateEnginePill();
      setInterval(refreshEngineStatus, 20000);
    } catch (e) {
      console.error(e);
      toast('初始化失败：' + e.message, 'err', 5000);
    }
  }

  async function loadAssets() {
    const j = await api('/api/assets');
    state.groups = j.groups || [];
    state.assets = [];
    for (const g of state.groups) {
      for (const item of g.items || []) {
        state.assets.push({ ...item, group: g.name });
      }
    }
    state.root = j.root || '';
    renderLibrary();
  }

  async function refreshEngineStatus() {
    try {
      const e = await api('/api/engines');
      state.engines = e;
      updateEnginePill();
    } catch (err) {}
  }

  function updateEnginePill() {
    const pill = $('#enginePill');
    const nameEl = $('#engineName');
    const stateEl = $('#engineState');
    if (!pill) return;
    const eng = state.engine || 'mock';
    pill.classList.remove('on', 'warn', 'off');
    if (eng === 'mock') {
      nameEl.textContent = '本地材质';
      stateEl.textContent = '可用';
      pill.classList.add('on');
    } else if (eng === 'comfy') {
      const ok = !!(state.engines && state.engines.comfy && state.engines.comfy.available);
      nameEl.textContent = 'ComfyUI · Qwen';
      stateEl.textContent = ok ? '已连接' : '未连接';
      pill.classList.add(ok ? 'on' : 'off');
    } else if (eng === 'gemini') {
      const g = state.engines && state.engines.gemini;
      nameEl.textContent = 'Gemini';
      stateEl.textContent = g && g.configured ? '已配置' : '未配置';
      pill.classList.add(g && g.configured ? 'warn' : 'off');
    } else {
      nameEl.textContent = '未选择引擎';
      stateEl.textContent = '';
      pill.classList.add('warn');
    }
  }

  async function routeFromUrl() {
    const p = new URLSearchParams(location.search);
    const job = p.get('job');
    const key = p.get('key');
    if (job) {
      try {
        const info = await api('/api/rig?' + qs({ job }));
        await openWorkspace(info.sourceKey || (info.asset && info.asset.key), { productId: job });
        return;
      } catch (e) {
        console.warn(e);
      }
    }
    if (key) {
      await openWorkspace(key);
      return;
    }
    showLibrary();
  }

  function bindChrome() {
    if (bindChrome.done) return;
    bindChrome.done = true;
    $('#btnEngineSettings').addEventListener('click', openEngineModal);
    $('#enginePill').addEventListener('click', openEngineModal);

    $('#btnBackLibrary').addEventListener('click', () => { if (hooks.onView) hooks.onView('library'); });
    const goBrowse = $('#btnGoBrowse2');
    if (goBrowse) goBrowse.addEventListener('click', () => { if (hooks.onView) hooks.onView('browse'); });
    $('#btnNewVersion').addEventListener('click', newReskin);
    $('#btnRenameDoc').addEventListener('click', renameDoc);
    $('#btnDeleteDoc').addEventListener('click', deleteDoc);
    $('#btnRevealDoc').addEventListener('click', revealDoc);

    $('#modeSwitch').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mode]');
      if (!b) return;
      if (b.dataset.mode === 'anim' && !state.hasAnim) {
        toast('这套资产没有 .skel / .json，不能播放动画', 'err');
        return;
      }
      switchMode(b.dataset.mode);
    });

    $('#btnRun').addEventListener('click', runJob);
    $('#btnCancelJob').addEventListener('click', cancelJob);
    $('#btnLog').addEventListener('click', () => toggleLog(true));
    $('#btnCloseLog').addEventListener('click', () => toggleLog(false));
    $('#btnClearLog').addEventListener('click', () => { $('#logBody').innerHTML = ''; });

    $('#engineList').addEventListener('click', (e) => {
      const opt = e.target.closest('.engine-option');
      if (!opt) return;
      selectEngineOption(opt.dataset.engine);
    });
    $('#btnTestComfy').addEventListener('click', testComfy);
    $('#btnTestGemini').addEventListener('click', testGemini);
    $('#btnSaveEngine').addEventListener('click', saveEngine);

    $$('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(b.dataset.close)));
    bindAsk();
    $$('.modal').forEach((m) => m.addEventListener('mousedown', (e) => {
      if (e.target === m) closeModal(m.id);
    }));
    document.addEventListener('keydown', onHotkey);
    window.addEventListener('beforeunload', () => { if (state.currentKey) savePromptsNow(true); });
  }

  function onHotkey(e) {
    if (e.key === 'Escape') {
      if (askResolver) { finishAsk(null); return; }
      for (const id of ['imageModal', 'promptModal', 'engineModal']) {
        const m = $('#' + id);
        if (m && !m.hidden) { closeModal(id); return; }
      }
      if (!$('#logDrawer').hidden) { toggleLog(false); return; }
    }
    if (e.key === '/' && state.view === 'studio' && document.activeElement !== $('#regionSearch')) {
      e.preventDefault();
      const box = $('#regionSearch');
      if (box) box.focus();
    }
    const editing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement && document.activeElement.tagName);
    if (editing) return;
    if (state.mode === 'anim' && state.anim) {
      if (e.code === 'Space') {
        e.preventDefault();
        const b = document.querySelector('.anim-toolbar [data-act="play"]');
        b && b.click();
      }
      if (e.code === 'ArrowLeft') { e.preventDefault(); const b = document.querySelector('.anim-toolbar [data-act="prev"]'); b && b.click(); }
      if (e.code === 'ArrowRight') { e.preventDefault(); const b = document.querySelector('.anim-toolbar [data-act="next"]'); b && b.click(); }
    }
    if (e.ctrlKey && e.code === 'Enter' && state.view === 'studio') {
      e.preventDefault();
      if (!$('#btnRun').disabled) runJob();
    }
  }

  /* ============================================================
     资产库
     ============================================================ */

  function showLibrary() {
    state.view = 'library';
    AnimView.destroy();
    state.anim = null;
    if (hooks.onView) hooks.onView('library');
  }

  function showStudio() {
    state.view = 'studio';
    if (hooks.onView) hooks.onView('studio');
    renderCrumb();
  }

  function renderLibrary() {
    if (!state.assets.length) {
      $('#assetGrid').innerHTML = '<div class="empty">资产目录里没有找到 Spine 资产。<br>检查 config.json 的 spine_root，或点右上角「刷新资产」。</div>';
      $('#assetCount').textContent = '0';
      $('#rootPath').textContent = state.root || '—';
      return;
    }
    $('#rootPath').textContent = state.root || '—';
    $('#assetCount').textContent = fmtNum(state.assets.length);
    $('#libProductCount').textContent = fmtNum(state.productsAll.length);
    // 成品数量以最新库为准，避免新建成品后角标还是旧值
    for (const a of state.assets) {
      a.products = (state.productsAll || []).filter((p) => p.source && p.source.key === a.key).length;
    }

    const groups = [{ name: '', label: '全部', count: state.assets.length }];
    for (const g of state.groups) {
      groups.push({ name: g.name, label: g.name, count: (g.items || []).length });
    }
    $('#groupStrip').innerHTML = groups.map((g) => {
      const active = (state.libGroup || '') === g.name;
      return `<button class="group-tab ${active ? 'active' : ''}" data-group="${esc(g.name)}">${esc(g.label)}<b>${g.count}</b></button>`;
    }).join('');
    $$('#groupStrip .group-tab').forEach((b) => b.addEventListener('click', () => {
      state.libGroup = b.dataset.group;
      renderLibrary();
    }));

    const sel = $('#libGroupFilter');
    const cur = state.libGroup || '';
    sel.innerHTML = '<option value="">全部分组</option>' + state.groups.map((g) => `<option value="${esc(g.name)}">${esc(g.name)}</option>`).join('');
    sel.value = cur;

    let items = state.assets.slice();
    if (state.libGroup) items = items.filter((a) => a.group === state.libGroup);
    if (state.libSearch) {
      const q = state.libSearch.toLowerCase();
      items = items.filter((a) => (a.name + ' ' + a.key + ' ' + (a.spine_version || '')).toLowerCase().includes(q));
    }
    items.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'));

    if (!items.length) {
      $('#assetGrid').innerHTML = '<div class="empty">没有匹配的资产</div>';
      return;
    }
    $('#assetGrid').innerHTML = items.map((a) => {
      const ver = a.spine_version ? `Spine ${esc(a.spine_version)}` : 'Spine —';
      const canvas = a.canvas && a.canvas.length ? `${a.canvas[0]}×${a.canvas[1]}` : '';
      const prod = Number(a.products || 0);
      return `<div class="asset-card" data-key="${esc(a.key)}">
        <div class="asset-thumb">
          <img loading="lazy" src="${assetThumbUrl(a.key)}" data-fb="${assetFallbackUrl(a.key)}" alt="">
          <span class="asset-group-badge">${esc(a.group || '其他')}</span>
          ${prod ? `<span class="asset-prod-badge">${prod} 个成品</span>` : ''}
        </div>
        <div class="asset-body">
          <div class="asset-name" title="${esc(a.key)}">${esc(a.name)}</div>
          <div class="asset-meta"><span class="ver">${ver}</span><span>${canvas}</span><span>${(a.png || []).length} 页</span></div>
          <div class="asset-open"><span>${prod ? prod + ' 个换装成品' : '还没有换装成品'}</span><b>打开换装文件 →</b></div>
        </div>
      </div>`;
    }).join('');
    $$('#assetGrid .asset-card').forEach((card) => {
      card.addEventListener('click', () => openWorkspace(card.dataset.key));
    });
    $$('#assetGrid img').forEach((img) => {
      img.addEventListener('error', () => {
        if (img.dataset.fb) {
          img.src = img.dataset.fb;
          delete img.dataset.fb;
        } else {
          img.style.display = 'none';
        }
      });
    });
  }

  /* ============================================================
     打开换装文件
     ============================================================ */

  async function flushPrompts() {
    if (!state.currentKey) return;
    await savePromptsNow(true);
  }

  function promptSaveBody() {
    const body = { prompts: state.prompts };
    if (state.productId) body.job = state.productId;
    else body.key = state.currentKey;
    return body;
  }

  async function openWorkspace(key, opts = {}) {
    if (!key) return toast('资产 key 为空', 'err');
    if (state.currentKey && state.currentKey !== key) await flushPrompts();
    AnimView.destroy();
    state.anim = null;

    state.currentKey = key;
    state.productId = null;
    state.product = null;
    state.productRegions = new Set();
    state.productPrompts = {};
    state.assetPreset = state.preset;
    state.assetStyle = state.style;
    state.selected = new Set();
    state.focus = null;
    state.prompts = {};
    state.promptOrigins = {};
    state.skin = '';
    state.group = '';
    state.search = '';
    state.mode = 'parts';
    state.stageZoom = 1; state.stagePanX = 0; state.stagePanY = 0;
    state.job = null;
    state.lastLogCount = 0;
    $('#logBody').innerHTML = '';
    $('#regionSearch').value = '';

    showStudio();
    $('#partsView').innerHTML = '<div class="empty">正在读取换装文件…</div>';

    try {
      const [payload, prompts, lib, docRes] = await Promise.all([
        api('/api/asset?' + qs({ key })),
        api('/api/prompts?' + qs({ key })).catch(() => ({ prompts: {} })),
        api('/api/library'),
        api('/api/doc/by-key?' + qs({ key })).catch(() => ({ doc: null })),
      ]);
      state.payload = payload;
      state.asset = payload.asset;
      state.doc = docRes && docRes.doc ? docRes.doc : null;
      state.docId = state.doc ? state.doc.id : '';
      state.prompts = prompts.prompts || {};
      if (!Object.keys(state.prompts).length && state.doc && state.doc.draftPrompts) {
        state.prompts = Object.assign({}, state.doc.draftPrompts);
      }
      const payloadRegions = (payload.regions || []).length;
      if (!payloadRegions && state.doc && state.doc.sourceFull && state.doc.sourceFull.atlas_path) {
        toast('这个源资产的图集已经找不到了，只能查看历史成品', 'err', 4800);
      }      state.productsAll = lib.items || [];
      state.products = state.productsAll.filter((p) => (p.source && p.source.key) === key);
      state.hasAnim = !!(state.asset && (state.asset.skel || state.asset.json));
      const focusRegion = pickFocus(payload.regions || []);
      state.focus = focusRegion.index;
      state.selected = new Set([focusRegion.index]);

      restorePartsDom();
      renderWorkspaceChrome();
      renderProducts();
      renderPartsFilters();
      renderPartsGrid();
      renderPartStage();
      renderInspector();
      renderJobSettings();
      updateCounts();
      updateRunDock();
      renderCenterTitle();

      const wantMode = new URLSearchParams(location.search).get('mode');
      if (opts.productId) {
        await selectProduct(opts.productId, { silent: true });
        if (wantMode === 'anim' && state.hasAnim) switchMode('anim');
        else switchMode('parts');
      } else {
        if (wantMode === 'anim' && state.hasAnim) switchMode('anim');
        else switchMode('parts');
      }
      history.replaceState(null, '', '?' + qs({ doc: state.docId || '', v: state.productId || '' }));
    } catch (e) {
      console.error(e);
      toast('打开失败：' + e.message, 'err', 5000);
      $('#partsView').innerHTML = `<div class="empty err">打开失败：${esc(e.message)}</div>`;
    }
  }

  function restorePartsDom() {
    $('#partsView').innerHTML = `
      <div class="part-stage" id="partStage"></div>
      <div class="parts-dock">
        <div class="parts-toolbar">
          <input type="text" id="regionSearch" placeholder="筛选部件名 / 部位…">
          <select id="skinSelect" class="mini-select" title="按皮肤前缀筛选，选中会勾选该套全部块">
            <option value="">全部皮肤</option>
          </select>
          <div class="seg" id="partGroupFilter"></div>
          <span class="spacer"></span>
          <button class="btn ghost xs" data-select="all">全选</button>
          <button class="btn ghost xs" data-select="none">清空</button>
          <button class="btn ghost xs" data-select="invert">反选</button>
          <span class="sel-count"><b id="selCount">0</b> / <span id="totalCount">0</span></span>
        </div>
        <div class="parts-grid" id="partsGrid"></div>
      </div>`;
    bindPartsDom();
    $('#regionSearch').value = state.search;
  }

  function bindPartsDom() {
    $('#regionSearch').addEventListener('input', (e) => {
      state.search = e.target.value.trim();
      renderPartsGrid();
    });
    $('#skinSelect').addEventListener('change', (e) => {
      state.skin = e.target.value;
      if (state.skin) {
        const pool = filteredRegions({ ignoreSkin: true }).filter((r) => r.skin === state.skin);
        state.selected = new Set(pool.map((r) => r.index));
        if (pool.length) state.focus = pickFocus(pool).index;
      }
      renderPartsGrid();
      renderPartStage();
      renderInspector();
      updateCounts();
      updateRunDock();
      if (state.mode === 'anim' && state.anim && state.skin) state.anim.setSkin(state.skin);
    });
    $('#partGroupFilter').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-group]');
      if (!b) return;
      state.group = b.dataset.group;
      renderGroupFilter();
      renderPartsGrid();
    });
    $('.parts-toolbar').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-select]');
      if (!b) return;
      const pool = filteredRegions();
      if (b.dataset.select === 'all') state.selected = new Set(pool.map((r) => r.index));
      else if (b.dataset.select === 'none') state.selected = new Set();
      else if (b.dataset.select === 'invert') {
        state.selected = new Set(pool.filter((r) => !state.selected.has(r.index)).map((r) => r.index));
      }
      if (state.focus == null && pool.length) state.focus = pickFocus(pool).index;
      updateSelectionUI();
      updateRunDock();
    });
  }

  function renderWorkspaceChrome() {
    const a = state.asset || {};
    const cover = state.doc && state.doc.cover ? state.doc.cover : assetThumbUrl(state.currentKey);
    $('#wsFileThumb').style.backgroundImage = `url("${cover}")`;
    $('#wsFileTitle').textContent = (state.doc && state.doc.name) || a.name || a.key || '—';
    $('#wsFileTitle').title = (state.doc && state.doc.name) || a.name || '';
    const skins = new Set((state.payload.regions || []).map((r) => r.skin).filter(Boolean));
    $('#wsFileMeta').textContent = `${a.name || ''} · ${a.group || '其他'} · Spine ${a.spine_version || '—'} · ${fmtNum(state.payload.regions.length)} 块 · ${skins.size} 套皮肤`;
    renderCrumb();
    updateProductChip();
  }

  function renderCrumb() {
    if (!state.asset) return;
    const a = state.asset;
    const prod = state.product ? state.product.displayName : '原始资产';
    $('#crumb').innerHTML =
      `<span class="crumb-dim">文件库</span><i>/</i>` +
      `<b>${esc((state.doc && state.doc.name) || a.name)}</b><i>/</i>` +
      `<span class="crumb-chip">换装工具</span><i>/</i>` +
      `<span>${esc(prod)}</span>`;
  }

  function updateProductChip() {
    const chip = $('#versionChip');
    if (!chip) return;
    if (!state.product) {
      chip.textContent = state.doc ? '原始资产 · 未换装' : '原始资产';
      chip.className = 'chip muted';
    } else {
      chip.textContent = state.product.displayName || state.product.id;
      chip.className = 'chip';
    }
  }

  function pickFocus(regions) {
    if (!regions || !regions.length) return { index: null };
    const prefer = ['躯干', '身体', '衣物', '头部', '护甲', '手臂'];
    for (const p of prefer) {
      const hit = regions.find((r) => r.part === p);
      if (hit) return hit;
    }
    let best = regions[0];
    for (const r of regions) {
      if ((r.w || 0) * (r.h || 0) > (best.w || 0) * (best.h || 0)) best = r;
    }
    return best;
  }

  /* ============================================================
     成品列表
     ============================================================ */

  function sortProducts(items) {
    return items.slice().sort((a, b) => String(b.id).localeCompare(String(a.id)));
  }

  function renderProducts() {
    state.products = sortProducts(state.productsAll.filter((p) => (p.source && p.source.key) === state.currentKey));
    const countEl = $('#versionCount');
    if (countEl) countEl.textContent = String(state.products.length);
    const host = $('#versionList');
    if (!host) return;
    const origActive = !state.productId;
    let html = `<div class="product-item ${origActive ? 'active' : ''}" data-pid="">
      <div class="product-thumb" style="background-image:url('${assetThumbUrl(state.currentKey)}')"></div>
      <div class="product-body">
        <div class="product-name">原始资产</div>
        <div class="product-meta"><span>未换皮</span><span>·</span><span>可看动画</span></div>
      </div>
    </div>`;

    if (!state.products.length) {
      html += `<div class="version-empty"><b>还没有换装成品</b>选好部件、写完提示词后点右下角「开始换装」，生成完成会自动存进文件库。</div>`;
    }

    html += state.products.map((p) => {
      const active = state.productId === p.id;
      const running = p.status === 'running' || p.status === 'pending';
      const work = p.work || {};
      const eng = work.engine || '';
      const engLabel = eng === 'comfy' ? 'ComfyUI' : eng === 'gemini' ? 'Gemini' : '本地';
      const processed = work.processed;
      const total = work.totalRegions;
      const progress = running && total ? Math.round((processed || 0) / total * 100) : 0;
      const date = fmtDate(work.finishedAt);
      const cover = p.status === 'done' ? `/media/out?job=${encodeURIComponent(p.id)}&f=cover.png&v=${productStamp(p)}` : (p.urls && p.urls.thumb);
      return `<div class="product-item ${active ? 'active' : ''}" data-pid="${esc(p.id)}">
        <div class="product-thumb ${running ? 'running' : ''}" style="${cover ? `background-image:url('${cover}')` : ''}"></div>
        <div class="product-body">
          <div class="product-name" title="${esc(p.displayName)}">${esc(p.displayName)}</div>
          <div class="product-meta">
            <span class="eng ${eng || 'mock'}">${engLabel}</span>
            ${running ? `<span>${processed || 0}/${total || '?'} 块</span>` : `<span>${processed || 0} 块</span>`}
            ${date ? `<span>·</span><span>${date}</span>` : ''}
          </div>
          ${running ? `<div class="product-run"><i style="width:${progress}%"></i></div>` : ''}
        </div>
        <div class="product-actions">
          <button data-act="rename" data-id="${esc(p.id)}" title="重命名">✎</button>
          <button data-act="export" data-id="${esc(p.id)}" title="导出 ZIP">⇩</button>
          <button data-act="delete" data-id="${esc(p.id)}" title="删除">×</button>
        </div>
      </div>`;
    }).join('');

    host.innerHTML = html;
    $$('#versionList .product-item').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.product-actions')) return;
        const pid = el.dataset.pid;
        selectProduct(pid || null);
      });
    });
    $$('#versionList .product-actions button').forEach((b) => {
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = b.dataset.id;
        if (b.dataset.act === 'rename') renameProduct(id);
        else if (b.dataset.act === 'export') window.open('/api/library/export?id=' + encodeURIComponent(id), '_blank');
        else if (b.dataset.act === 'delete') deleteProduct(id);
      });
    });
  }

  async function selectProduct(pid, opts = {}) {
    const nextId = pid || null;
    const prevId = state.productId;
    // 切换成品/回到原始资产前，先把当前提示词存到当前作用域，
    // 否则旧成品的草稿会被写到新成品上。
    if (state.currentKey && state.productId !== nextId) {
      await savePromptsNow(true);
    }
    // 原始资产的风格和成品风格分开保存，避免选中成品后把它的风格带到别的成品/新成品。
    if (!prevId && nextId) {
      state.assetPreset = state.preset;
      state.assetStyle = state.style;
    }
    state.productId = nextId;
    state.product = pid ? state.products.find((p) => p.id === pid) || null : null;
    if (pid && !state.product) {
      state.productId = null;
      state.preset = state.assetPreset;
      state.style = state.assetStyle;
      toast('成品不存在或已被删除', 'err');
    }
    state.productRegions = new Set();
    state.productPrompts = {};
    state.prompts = {};
    state.promptOrigins = {};
    if (pid && state.product) {
      try {
        const j = await api('/api/library/item?' + qs({ id: pid }));
        let names = (j.item && j.item.regionNames) || [];
        const w = (j.item && j.item.work) || {};
        const wf = (j.item && j.item.workFull) || w;
        // 每个成品使用自己的风格，不继承上一个成品/资产级草稿。
        state.preset = wf.preset || '';
        state.style = wf.style || '';
        if (!names.length && w.processed && w.totalRegions && w.processed >= w.totalRegions && state.payload) {
          names = (state.payload.regions || []).map((r) => r.name);
        }
        state.productRegions = new Set(names);
        const saved = (j.item && j.item.workFull && j.item.workFull.region_prompts) || {};
        state.productPrompts = saved;
        // 成品有独立的提示词作用域：读取草稿（没有草稿才用已提交的提示词），
        // 不再和资产级草稿合并，避免一个成品的改动串到其他成品。
        const pp = await api('/api/prompts?' + qs({ job: pid })).catch(() => ({ prompts: {} }));
        state.prompts = pp.prompts || {};
        state.promptOrigins = {};
        for (const name of Object.keys(state.prompts)) {
          if ((state.prompts[name] || '').trim()) state.promptOrigins[name] = 'product';
        }
      } catch (e) { console.warn('读取成品明细失败', e); }
    } else if (state.currentKey) {
      // 回到原始资产时恢复资产级草稿和资产级风格。
      state.preset = state.assetPreset;
      state.style = state.assetStyle;
      try {
        const pp = await api('/api/prompts?' + qs({ key: state.currentKey }));
        state.prompts = pp.prompts || {};
      } catch (e) { state.prompts = {}; }
    }
    renderProducts();
    renderCrumb();
    syncStyleUI();
    updateProductChip();
    renderPartsGrid();
    renderPartStage();
    renderInspector();
    updateRunDock();
    if (state.mode === 'anim') {
      await mountAnim();
    }
    if (state.productId) history.replaceState(null, '', '?' + qs({ doc: state.docId || '', v: state.productId }));
    else history.replaceState(null, '', '?' + qs({ doc: state.docId || '' }));
    if (!opts.silent) {
      if (state.product) toast(`已切换成品：${state.product.displayName}`, '', 1800);
      else toast('已回到原始资产', '', 1600);
    }
  }

  /* ---------------- 自定义确认 / 输入弹窗 ---------------- */

  function finishAsk(value) {
    const resolve = askResolver;
    askResolver = null;
    const modal = $('#askModal');
    if (modal) modal.hidden = true;
    if (resolve) resolve(value);
  }

  function openAsk(opts = {}) {
    const modal = $('#askModal');
    if (!modal) return Promise.resolve(opts.input ? null : false);
    return new Promise((resolve) => {
      askResolver = resolve;
      $('#askTitle').textContent = opts.title || '确认';
      $('#askText').textContent = opts.message || '';
      const wrap = $('#askInputWrap');
      const input = $('#askInput');
      wrap.hidden = !opts.input;
      input.value = opts.value || '';
      const ok = $('#askOk');
      ok.textContent = opts.okText || '确定';
      ok.className = 'btn primary' + (opts.danger ? ' danger' : '');
      modal.hidden = false;
      setTimeout(() => {
        if (opts.input) { input.focus(); input.select(); }
        else ok.focus();
      }, 30);
    });
  }

  function bindAsk() {
    const modal = $('#askModal');
    if (!modal || modal.dataset.bound) return;
    modal.dataset.bound = '1';
    const cancel = () => finishAsk(null);
    $('#askCancel').addEventListener('click', cancel);
    $('#askX').addEventListener('click', cancel);
    $('#askOk').addEventListener('click', () => {
      const wrap = $('#askInputWrap');
      finishAsk(wrap.hidden ? true : $('#askInput').value.trim());
    });
    $('#askInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); $('#askOk').click(); }
    });
    modal.addEventListener('mousedown', (e) => { if (e.target === modal) cancel(); });
  }

  async function renameProduct(id) {
    const p = state.products.find((x) => x.id === id);
    if (!p) return;
    const name = await openAsk({
      title: '重命名成品',
      message: '只改成品库里的显示名称，不改提示词、贴图或源资产。',
      input: true,
      value: p.displayName || '',
      okText: '保存名称',
    });
    if (name === null) return;
    if (!name) { toast('成品名称不能为空', 'err'); return; }
    if (name === p.displayName) return;
    try {
      await postJSON('/api/library/rename', { id, name: name.trim() });
      await refreshProducts();
      toast('已重命名', 'ok');
    } catch (e) { toast('重命名失败：' + e.message, 'err'); }
  }

  async function deleteProduct(id) {
    const ok = await openAsk({
      title: '删除成品',
      message: '会删除这个成品自己的贴图、atlas、meta 和成品提示词；源资产和其他成品不受影响，不能恢复。',
      okText: '删除这个成品',
      danger: true,
    });
    if (!ok) return;
    try {
      await postJSON('/api/library/delete', { id });
      if (state.productId === id) state.productId = null;
      await refreshProducts();
      toast('已删除', 'ok');
      if (state.mode === 'anim') await mountAnim();
    } catch (e) { toast('删除失败：' + e.message, 'err'); }
  }

  async function refreshProducts() {    try {
      const lib = await api('/api/library');
      state.productsAll = lib.items || [];
      renderProducts();
      if (state.productId) {
        const p = state.productsAll.find((x) => x.id === state.productId);
        if (p) state.product = p;
      }
      await refreshDoc();
      if (hooks.onDocs) hooks.onDocs();
    } catch (e) { console.warn(e); }
  }

  async function refreshDoc() {
    if (!state.docId) return;
    try {
      const j = await api('/api/doc?' + qs({ id: state.docId }));
      state.doc = j.doc || null;
      renderWorkspaceChrome();
      renderCrumb();
    } catch (e) { /* 忽略 */ }
  }

  async function newReskin() {
    await selectProduct(null, { silent: true });
    switchMode('parts');
    const pool = filteredRegions();
    if (pool.length) {
      state.selected = new Set(pool.map((r) => r.index));
      updateSelectionUI();
      updateRunDock();
    }
    toast('已回到原始资产：选部件后生成，会往当前换装文件里新增一个成品');
  }

  async function renameDoc() {
    if (!state.docId) return toast('还没有换装文件，先生成一个成品', 'err');
    const old = (state.doc && state.doc.name) || state.asset.name;
    const name = await openAsk({
      title: '重命名换装文件',
      message: '这是文件库里的文件名，类似 PSD 文件名；里面的成品不受影响。',
      input: true,
      value: old,
      okText: '保存名称',
    });
    if (name === null || !name.trim() || name.trim() === old) return;
    try {
      const j = await postJSON('/api/doc/rename', { id: state.docId, name: name.trim() });
      state.doc = j.doc;
      renderWorkspaceChrome();
      renderCrumb();
      if (hooks.onDocs) hooks.onDocs();
      toast('已重命名', 'ok');
    } catch (e) { toast('重命名失败：' + e.message, 'err'); }
  }

  async function deleteDoc() {
    if (!state.docId) return toast('还没有换装文件', 'err');
    const ok = await openAsk({
      title: '删除换装文件',
      message: '会删除这个换装文件和它下面的全部成品（贴图、atlas、提示词）。原始素材不受影响，不能恢复。',
      okText: '删除整个文件',
      danger: true,
    });
    if (!ok) return;
    try {
      await postJSON('/api/doc/delete', { id: state.docId });
      state.doc = null;
      state.docId = '';
      state.currentKey = '';
      state.productId = null;
      state.product = null;
      state.productsAll = [];
      if (hooks.onDocs) hooks.onDocs();
      toast('已删除换装文件', 'ok');
      if (hooks.onView) hooks.onView('library');
    } catch (e) { toast('删除失败：' + e.message, 'err'); }
  }

  async function revealDoc() {
    if (!state.docId) return toast('还没有换装文件', 'err');
    try { await postJSON('/api/doc/reveal', { id: state.docId }); }
    catch (e) { toast('打开目录失败：' + e.message, 'err'); }
  }

  async function revealAsset() {
    if (!state.currentKey) return;
    try {
      await postJSON('/api/asset/reveal', { key: state.currentKey });
    } catch (e) { toast('打开目录失败：' + e.message, 'err'); }
  }

  /* ============================================================
     部件筛选 / 网格
     ============================================================ */

  function filteredRegions(opts = {}) {
    if (!state.payload) return [];
    const q = state.search.toLowerCase();
    return (state.payload.regions || []).filter((r) => {
      if (state.group && r.group !== state.group) return false;
      if (!opts.ignoreSkin && state.skin && r.skin !== state.skin) return false;
      if (q && !(r.name + ' ' + r.part).toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderPartsFilters() {
    const regions = state.payload.regions || [];
    const skins = Array.from(new Set(regions.map((r) => r.skin).filter(Boolean))).sort();
    const sel = $('#skinSelect');
    sel.innerHTML = '<option value="">全部皮肤</option>' + skins.map((s) =>
      `<option value="${esc(s)}">${esc(SKIN_LABEL[s] || s)}（${regions.filter((r) => r.skin === s).length} 块）</option>`
    ).join('');
    sel.value = state.skin;
    renderGroupFilter();
    $('#totalCount').textContent = String(regions.length);
  }

  function renderGroupFilter() {
    const regions = state.payload.regions || [];
    const counts = { '': regions.length };
    for (const r of regions) counts[r.group] = (counts[r.group] || 0) + 1;
    const order = [['', '全部'], ['head', '头部'], ['body', '身体'], ['weapon', '武器'], ['fx', '特效'], ['other', '其他']];
    $('#partGroupFilter').innerHTML = order.map(([g, label]) =>
      `<button data-group="${g}" class="${state.group === g ? 'active' : ''}">${label}<span style="opacity:.55;margin-left:3px">${counts[g] || 0}</span></button>`
    ).join('');
  }

  function renderPartsGrid() {
    const host = $('#partsGrid');
    if (!host || !state.payload) return;
    const regions = filteredRegions();
    if (!regions.length) {
      host.innerHTML = '<div class="empty">没有匹配的部件</div>';
      return;
    }
    const cols = (state.payload.grid && state.payload.grid.cols) || 18;
    const total = (state.payload.regions || []).length;
    const rows = Math.max(1, Math.ceil(total / cols));
    const sheetOrig = '/media/partsheet?' + qs({ key: state.currentKey });
    const sheetNew = state.productId ? '/media/partsheet?' + qs({ job: state.productId, t: productStamp(state.product) }) : '';
    const size = `${cols * 100}% auto`;

    host.innerHTML = regions.map((r) => {
      const col = r.cell % cols;
      const row = Math.floor(r.cell / cols);
      const bx = cols > 1 ? (col / (cols - 1)) * 100 : 0;
      const by = rows > 1 ? (row / (rows - 1)) * 100 : 0;
      const bgO = `background-image:url('${sheetOrig}');background-size:${size};background-position:${bx}% ${by}%`;
      const bgN = sheetNew ? `background-image:url('${sheetNew}');background-size:${size};background-position:${bx}% ${by}%` : '';
      const active = state.selected.has(r.index);
      const focused = state.focus === r.index;
      const changed = state.product && state.productRegions.has(r.name);
      const hasPrompt = !!(state.prompts[r.name] || '').trim();
      return `<div class="part-card ${active ? 'active' : ''} ${focused ? 'focused' : ''}" data-i="${r.index}" data-name="${esc(r.name)}" title="${esc(r.name)} · ${esc(r.part)} · ${r.w}×${r.h}">
        <div class="pc-visual">
          <div class="pc-half orig" style="${bgO}"><span class="pc-tag">原</span></div>
          ${sheetNew
            ? `<div class="pc-half new" style="${bgN}"><span class="pc-tag">新</span>${changed ? '<span class="pc-changed">已换</span>' : ''}</div>`
            : `<div class="pc-half new empty"><span class="pc-tag">新</span><span class="pc-empty-txt">选成品</span></div>`}
          ${hasPrompt ? '<span class="pc-prompt-dot" title="有专属提示词"></span>' : ''}
        </div>
        <div class="pc-meta"><b>${esc(r.name)}</b><span>${esc(r.part)} · ${r.w}×${r.h}</span></div>
      </div>`;
    }).join('');

    $$('#partsGrid .part-card').forEach((card) => {
      card.addEventListener('click', (e) => {
        selectPart(Number(card.dataset.i), e.shiftKey || e.ctrlKey || e.metaKey);
      });
    });
  }

  function updateSelectionUI() {
    $$('#partsGrid .part-card').forEach((card) => {
      const i = Number(card.dataset.i);
      card.classList.toggle('active', state.selected.has(i));
      card.classList.toggle('focused', state.focus === i);
    });
    updateCounts();
    renderPartStage();
    renderInspector();
  }

  function updateCounts() {
    $('#selCount').textContent = String(state.selected.size);
    $('#selChip').textContent = `${state.selected.size} 块`;
    renderCenterTitle();
  }

  function selectPart(index, additive) {
    if (!state.payload) return;
    if (additive) {
      if (state.selected.has(index)) state.selected.delete(index);
      else state.selected.add(index);
    } else {
      state.selected = new Set([index]);
    }
    state.focus = index;
    state.stageZoom = 1; state.stagePanX = 0; state.stagePanY = 0;
    updateSelectionUI();
    updateRunDock();
    const region = (state.payload.regions || []).find((r) => r.index === index);
    if (region && region.skin && state.mode === 'anim' && state.anim) {
      state.anim.setSkin(region.skin);
    }
    const card = document.querySelector(`#partsGrid .part-card[data-i="${index}"]`);
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest' });
  }

  function focusRegion() {
    if (!state.payload || state.focus == null) return null;
    return (state.payload.regions || []).find((r) => r.index === state.focus) || null;
  }

  /* ============================================================
     部件大图对比
     ============================================================ */

  function renderPartStage() {
    const stage = $('#partStage');
    if (!stage) return;
    const r = focusRegion();
    if (!r) {
      stage.innerHTML = `<div class="stage-empty">
        <div class="stage-empty-icon"></div>
        <b>从下方选择一个部件</b>
        <span>左边是原图，右边是换皮结果，可以严格对比</span>
      </div>`;
      return;
    }
    const hasNew = !!(state.product && state.product.status === 'done');
    const processed = state.product && state.productRegions.has(r.name);
    const newUrl = hasNew ? regionUrl(r, 'new', 512) : '';
    const origUrl = regionUrl(r, 'orig', 512);

    stage.innerHTML = `
      <div class="stage-tools">
        <button data-zoom="out" title="缩小">−</button>
        <button data-zoom="in" title="放大">＋</button>
        <button data-zoom="reset" title="复位">↺</button>
      </div>
      <div class="part-pane left">
        <span class="pane-label">原图</span>
        <div class="pane-img-wrap"><img data-variant="orig" src="${origUrl}" alt=""></div>
        <span class="pane-meta">${esc(r.name)} · ${r.w}×${r.h}</span>
      </div>
      <div class="part-pane right">
        <span class="pane-label right">${hasNew ? '换皮后' : '换皮后 · 未选择成品'}</span>
        ${hasNew
          ? `<div class="pane-img-wrap"><img data-variant="new" src="${newUrl}" alt=""></div>
             ${processed ? '' : '<span class="pane-flag">这块没有换</span>'}
             <span class="pane-meta">${esc(r.part)} · ${processed ? '已换装' : '沿用原图'}</span>`
          : `<div class="pane-empty"><b>${state.product ? '成品还在生成' : '还没有选择成品'}</b>${state.product ? '生成完成后这里会自动出现对比图' : '在左侧「换装成品」里选一个，右边就会显示同一块的换皮结果'}</div>`}
      </div>`;
    bindStage();
    applyStageTransform();
  }

  function bindStage() {
    const stage = $('#partStage');
    if (!stage) return;
    stage.querySelectorAll('[data-zoom]').forEach((b) => {
      b.addEventListener('click', () => {
        if (b.dataset.zoom === 'in') state.stageZoom = Math.min(6, state.stageZoom * 1.25);
        else if (b.dataset.zoom === 'out') state.stageZoom = Math.max(0.2, state.stageZoom / 1.25);
        else { state.stageZoom = 1; state.stagePanX = 0; state.stagePanY = 0; }
        applyStageTransform();
      });
    });
    stage.querySelectorAll('.pane-img-wrap img').forEach((img) => {
      img.addEventListener('click', () => {
        const r = focusRegion();
        if (!r) return;
        openImage(img.src, `${r.name} · ${r.part} · ${r.w}×${r.h}`);
      });
    });
    if (!stage.dataset.bound) {
      stage.dataset.bound = '1';
      stage.addEventListener('wheel', (e) => {
        if (!focusRegion()) return;
        e.preventDefault();
        const k = Math.exp(-e.deltaY * 0.0012);
        state.stageZoom = Math.min(6, Math.max(0.2, state.stageZoom * k));
        applyStageTransform();
      }, { passive: false });
      stage.addEventListener('dblclick', () => {
        state.stageZoom = 1; state.stagePanX = 0; state.stagePanY = 0;
        applyStageTransform();
      });
      stage.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || e.target.closest('.stage-tools')) return;
        state.draggingStage = { x: e.clientX, y: e.clientY, px: state.stagePanX, py: state.stagePanY };
        stage.classList.add('dragging');
        try { stage.setPointerCapture(e.pointerId); } catch (err) {}
      });
      stage.addEventListener('pointermove', (e) => {
        const d = state.draggingStage;
        if (!d) return;
        state.stagePanX = d.px + (e.clientX - d.x);
        state.stagePanY = d.py + (e.clientY - d.y);
        applyStageTransform();
      });
      const end = () => { state.draggingStage = null; stage.classList.remove('dragging'); };
      stage.addEventListener('pointerup', end);
      stage.addEventListener('pointercancel', end);
    }
  }

  function applyStageTransform() {
    const t = `translate(${state.stagePanX}px, ${state.stagePanY}px) scale(${state.stageZoom})`;
    $$('#partStage .pane-img-wrap img').forEach((img) => { img.style.transform = t; });
  }

  /* ============================================================
     右侧：部件详情 + 提示词
     ============================================================ */

  function renderInspector() {
    const host = $('#inspector');
    if (!host) return;
    const r = focusRegion();
    if (!r) {
      host.innerHTML = `<div class="insp">
        <div class="insp-head"><h3>部件详情</h3></div>
        <div class="insp-empty"><b>还没有选中部件</b>在中间下方点一块部件，这里会显示它的原图、换皮结果，以及只作用于这一块的提示词。</div>
        <div class="kv">
          <span>资产</span><b>${esc(state.asset ? state.asset.name : '—')}</b>
          <span>部件数</span><b>${state.payload ? fmtNum(state.payload.regions.length) : '—'}</b>
          <span>成品</span><b>${state.product ? esc(state.product.displayName) : '原始资产'}</b>
        </div>
      </div>`;
      return;
    }
    const hasNew = !!(state.product && state.product.status === 'done');
    const processed = state.product && state.productRegions.has(r.name);
    const prompt = state.prompts[r.name] || '';
    const productPrompt = (state.productPrompts && state.productPrompts[r.name]) || '';
    const fromProduct = state.promptOrigins[r.name] === 'product' && !!prompt;
    const skin = r.skin || '';
    host.innerHTML = `<div class="insp">
      <div class="insp-head"><h3>当前部件</h3><span class="idx">#${r.index}</span></div>
      <div class="part-preview">
        <div class="pv orig" style="background-image:url('${regionUrl(r, 'orig', 512)}');background-size:contain;background-repeat:no-repeat"></div>
        <div class="pv new ${hasNew ? '' : 'empty'}" ${hasNew ? `style="background-image:url('${regionUrl(r, 'new', 512)}');background-size:contain;background-repeat:no-repeat"` : ''}></div>
      </div>
      <div class="part-title">${esc(r.name)}</div>
      <div class="part-sub">${esc(r.part)} · ${r.w}×${r.h} · ${skin ? '皮肤 ' + esc(skin) : '默认皮肤'}</div>
      <div class="kv">
        <span>大类</span><b>${esc(GROUP_LABEL[r.group] || r.group || '其他')}</b>
        <span>图集单元</span><b class="mono">#${r.cell}</b>
        <span>换装状态</span><b>${state.product ? (processed ? '已换装' : '未换装') : '原始资产'}</b>
      </div>
      <div class="prompt-block">
        <div class="prompt-label"><b>这块的提示词</b><span>${state.selected.size > 1 ? `先改这块，再填入全部 ${state.selected.size} 块` : '只作用于当前部件'}</span><span class="spacer"></span><button class="mini-btn" id="btnPromptPreview">查看最终</button></div>
        <textarea id="partPrompt" placeholder="写这一块要变成什么样。例：银白长发，发尾冰蓝渐变，发型不变…">${esc(prompt)}</textarea>
        ${productPrompt && productPrompt !== prompt ? `<div class="prompt-history"><b>当前成品当时用的提示词</b><div>${esc(productPrompt).replace(/\n/g, '<br>')}</div></div>` : ''}
        <div class="prompt-hint">${fromProduct ? '已恢复当前成品当时使用的提示词；直接改会把新内容作为这一块的新提示词。' : '这一块优先；不填才用下面的整体风格。整体风格只是附加描述，留空就完全不用。'}</div>
        <div class="prompt-actions">
          <button class="btn ghost xs" id="btnSuggest">用推荐描述</button>
          <button class="btn ghost xs" id="btnClearPrompt">清空</button>
          <button class="btn ghost xs" id="btnApplySame">填入全部已选${state.selected.size > 1 ? `（${state.selected.size}）` : ''}</button>
        </div>
      </div>
    </div>`;

    const ta = $('#partPrompt');
    ta.addEventListener('input', () => {
      const v = ta.value.trim();
      if (v) state.prompts[r.name] = ta.value;
      else delete state.prompts[r.name];
      delete state.promptOrigins[r.name];
      scheduleSavePrompts();
      updatePromptDot(r.index);
      updateRunDock();
    });
    $('#btnPromptPreview').addEventListener('click', () => showPromptPreview(r));
    $('#btnSuggest').addEventListener('click', () => suggestPrompt(r, ta));
    $('#btnClearPrompt').addEventListener('click', () => {
      ta.value = '';
      delete state.prompts[r.name];
      delete state.promptOrigins[r.name];
      scheduleSavePrompts();
      updatePromptDot(r.index);
      updateRunDock();
    });
    $('#btnApplySame').addEventListener('click', () => {
      const text = ta.value.trim();
      if (!text) return toast('先写一条提示词', 'err');
      const targets = (state.payload.regions || []).filter((region) => state.selected.has(region.index));
      if (!targets.length) return toast('先选中部件', 'err');
      for (const region of targets) {
        state.prompts[region.name] = text;
        delete state.promptOrigins[region.name];
      }
      scheduleSavePrompts();
      renderPartsGrid();
      updateRunDock();
      toast(`已把同一条提示词填入 ${targets.length} 块已选部件`, 'ok');
    });
  }

  function updatePromptDot(index) {
    const r = (state.payload.regions || []).find((x) => x.index === index);
    if (!r) return;
    const card = document.querySelector(`#partsGrid .part-card[data-i="${index}"]`);
    if (!card) return;
    const dot = card.querySelector('.pc-prompt-dot');
    const has = !!(state.prompts[r.name] || '').trim();
    if (has && !dot) {
      const span = document.createElement('span');
      span.className = 'pc-prompt-dot';
      span.title = '有专属提示词';
      card.querySelector('.pc-visual').appendChild(span);
    } else if (!has && dot) dot.remove();
  }

  function scheduleSavePrompts() {
    clearTimeout(state.promptTimer);
    state.promptTimer = setTimeout(() => savePromptsNow(), 600);
  }

  async function savePromptsNow(silent) {
    if (!state.currentKey) return;
    clearTimeout(state.promptTimer);
    state.promptTimer = null;
    try {
      await postJSON('/api/prompts', promptSaveBody());
    } catch (e) {
      if (!silent) toast('提示词保存失败：' + e.message, 'err');
    }
  }

  async function suggestPrompt(r, ta) {
    try {
      let s = state.suggestCache[r.part];
      if (!s) {
        const j = await api('/api/prompt/suggest?' + qs({ name: r.name }));
        s = j.suggestion || '';
        state.suggestCache[r.part] = s;
      }
      ta.value = s;
      state.prompts[r.name] = s;
      scheduleSavePrompts();
      updatePromptDot(r.index);
      updateRunDock();
    } catch (e) { toast('推荐描述获取失败：' + e.message, 'err'); }
  }

  async function showPromptPreview(r) {
    const style = $('#styleCustom') ? $('#styleCustom').value : state.style;
    try {
      const j = await postJSON('/api/prompt/preview', {
        name: r.name, w: r.w, h: r.h, style,
        regionPrompt: state.prompts[r.name] || '',
        group: r.group || '',
      });
      $('#promptModalTitle').textContent = '最终提示词 · ' + r.name;
      $('#promptPre').textContent = j.prompt + (j.negative ? '\n\n【负面提示词】\n' + j.negative : '');
      $('#promptModal').hidden = false;
    } catch (e) { toast('生成提示词预览失败：' + e.message, 'err'); }
  }

  /* ============================================================
     右侧：任务设置
     ============================================================ */

  function syncStyleUI() {
    const ta = $('#styleCustom');
    if (ta) ta.value = state.style;
    $$('#jobSettings .style-chip').forEach((x) => x.classList.toggle('active', x.dataset.preset === state.preset));
  }

  function renderJobSettings() {
    const host = $('#jobSettings');
    if (!host) return;
    host.innerHTML = `<div class="job-section">
      <h3>整体风格</h3>
      <div class="style-presets">
        ${state.presets.map((name) => `<button class="style-chip ${state.preset === name ? 'active' : ''}" data-preset="${esc(name)}">${esc(name)}</button>`).join('')}
      </div>
        <textarea id="styleCustom" placeholder="留空则完全不用整体风格；逐部件提示词优先…">${esc(state.style)}</textarea>
      <div class="field-row" style="margin-top:8px">
        <div class="field grow">
          <label>处理范围</label>
          <div class="prompt-hint" style="margin:2px 0 0">只改选中块，未选中块保持原样（固定）。</div>
        </div>
      </div>
      <div class="prompt-hint">透明边自动保留，不需要勾选；颜色完全由提示词决定，不再锁原色。编辑现有成品时，选中块会重新从原始资产生成，未选中的块保留当前成品。</div>
      <div class="prompt-hint">当前引擎：<b id="engineNote" style="color:var(--muted)">${engineLabel(state.engine)}</b>。换引擎点顶栏右侧的 ⚙。</div>
    </div>`;

    $$('#jobSettings .style-chip').forEach((b) => b.addEventListener('click', () => {
      state.preset = b.dataset.preset;
      state.style = state.styles[state.preset] || '';
      $('#styleCustom').value = state.style;
      $$('#jobSettings .style-chip').forEach((x) => x.classList.toggle('active', x === b));
      updateRunDock();
    }));
    $('#styleCustom').addEventListener('input', (e) => {
      state.style = e.target.value;
      state.preset = '';
      $$('#jobSettings .style-chip').forEach((x) => x.classList.remove('active'));
    });
    updateRunDock();
  }

  function engineLabel(engine) {
    return engine === 'comfy' ? 'ComfyUI · Qwen' : engine === 'gemini' ? 'Gemini · nano-banana' : '本地材质';
  }

  function updateRunDock() {
    const count = state.selected.size;
    const total = state.payload ? state.payload.regions.length : 0;
    const promptCount = Object.keys(state.prompts).filter((k) => (state.prompts[k] || '').trim()).length;
    const running = !!state.job && (state.job.status === 'running' || state.job.status === 'pending');
    const btn = $('#btnRun');
    const info = $('#runInfo');
    if (btn) {
      btn.disabled = !count || running || !state.payload;
      btn.innerHTML = running
        ? (state.productId ? '更新中…' : '换装中…')
        : (state.productId ? `更新当前成品 <b>${count}</b>` : `开始换装 <b>${count}</b>`);
    }
    if ($('#runCount')) $('#runCount').textContent = String(count);
    if (info) {
      if (!state.payload) info.textContent = '打开换装文件后开始';
      else if (running) info.innerHTML = `<b>${esc(state.job.phase || '换装中')}</b> · ${state.job.done || 0}/${state.job.total || 0} 块`;
      else info.innerHTML = `${state.productId ? '选中块从原始资产重绘，未选中块保留当前成品' : '将生成新成品'} · ${count} / ${total} 块 · ${esc(engineLabel(state.engine))} · ${esc(state.preset || '自定义风格')}${promptCount ? ` · <b>${promptCount}</b> 条专属提示词` : ''}`;
    }
  }

  /* ============================================================
     运行任务
     ============================================================ */

  function ensureEngineReady() {
    const eng = state.engine;
    if (eng === 'mock') return true;
    if (eng === 'comfy') {
      const c = state.engines && state.engines.comfy;
      if (!c || !c.available) {
        toast('ComfyUI 未连接，点顶栏齿轮检查地址或先启动 ComfyUI', 'err', 4200);
        openEngineModal();
        return false;
      }
    }
    if (eng === 'gemini') {
      const g = state.engines && state.engines.gemini;
      if (!g || !g.configured) {
        toast('Gemini 还没配置 API Key，点顶栏齿轮设置', 'err', 4200);
        openEngineModal();
        return false;
      }
    }
    return true;
  }

  async function runJob() {
    if (!state.payload || !state.selected.size) return;
    if (state.job && (state.job.status === 'running' || state.job.status === 'pending')) return;
    if (!ensureEngineReady()) return;

    // 先把当前逐部件提示词落盘，避免“任务已发出去、提示词还没保存”
    await savePromptsNow(true);

    const regions = Array.from(state.selected).sort((a, b) => a - b);
    const regionPrompts = {};
    for (const idx of regions) {
      const r = (state.payload.regions || []).find((x) => x.index === idx);
      if (!r) continue;
      const text = (state.prompts[r.name] || '').trim();
      if (text) regionPrompts[r.name] = text;
    }
    const style = ($('#styleCustom') ? $('#styleCustom').value : state.style) || '';
    const preset = state.preset || '自定义';
    const body = {
      key: state.currentKey,
      regions,
      engine: state.engine,
      preset,
      style,
      pad: 0,
      keepAlpha: true,
      colorLock: false,
      regionPrompts,
      partPrompts: {},
    };
    if (state.docId) body.docId = state.docId;
    if (state.productId) body.versionId = state.productId;

    try {
      const j = await postJSON('/api/job', body);
      if (j.docId) state.docId = j.docId;
      state.job = j.job;
      state.lastLogCount = 0;
      $('#logBody').innerHTML = '';
      toggleLog(false);
      setStatus(state.productId ? '正在更新成品…' : '正在换装…', 'busy');
      showRunProgress(true, 0, j.job.total || regions.length, '准备中…');
      $('#btnCancelJob').hidden = false;
      updateRunDock();
      toast(state.productId ? `正在更新当前成品：${state.product.displayName}` : `任务已开始：${regions.length} 块`, 'ok');
      startPolling(j.job.id);
    } catch (e) {
      toast('启动失败：' + e.message, 'err', 5000);
    }
  }

  function startPolling(jid) {
    stopPolling();
    state.pollFail = 0;
    state.pollTimer = setInterval(() => pollJob(jid), 1200);
    pollJob(jid);
  }

  function stopPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = null;
  }

  async function pollJob(jid) {
    try {
      const j = await api('/api/job?' + qs({ id: jid }));
      const job = j.job;
      state.job = job;
      state.pollFail = 0;
      const pct = job.total ? Math.min(100, Math.round((job.done || 0) / job.total * 100)) : 0;
      showRunProgress(true, pct, job.done || 0, job.total || 0, job.phase || '');
      updateStatusFromJob(job);
      appendLogs(job.logs || []);
      updateRunDock();
      updateProductRunning(job);

      if (job.status === 'done') {
        stopPolling();
        showRunProgress(false);
        $('#btnCancelJob').hidden = true;
        setStatus('换装完成', 'ok');
        toast(job.editId ? '当前成品已更新（没有新建文件）' : '换装完成，已生成新成品', 'ok', 4200);
        await sleep(150);
        await refreshProducts();
        // 保持在用户当前所在的视图：部件对比就继续显示当前选中的块，
        // 动画就继续显示当前动作；不要因为生成完成自动跳到动画。
        const sameProduct = !!(job.editId && state.productId === job.id);
        if (sameProduct) {
          // 原地更新同一个成品时不要再走 selectProduct，避免重载提示词、
          // 重建整块工作区造成“像刷新了一次”的感觉。
          renderProducts();
          renderPartsGrid();
          renderPartStage();
          renderInspector();
          updateProductChip();
          if (state.mode === 'anim') await mountAnim();
        } else {
          await selectProduct(job.id, { silent: true });
        }
        state.job = null;
        updateRunDock();
      } else if (job.status === 'error' || job.status === 'cancelled') {
        stopPolling();
        showRunProgress(false);
        $('#btnCancelJob').hidden = true;
        setStatus(job.status === 'error' ? '任务失败' : '已取消', job.status === 'error' ? 'err' : '');
        if (job.status === 'error') {
          toggleLog(true);
          toast('任务失败：' + (job.error || '看运行日志'), 'err', 5000);
        }
        state.job = null;
        updateRunDock();
        refreshProducts();
      }
    } catch (e) {
      state.pollFail++;
      if (state.pollFail > 6) {
        stopPolling();
        setStatus('任务状态读取失败', 'err');
        toast('任务状态读取失败：' + e.message, 'err', 4000);
      }
    }
  }

  async function cancelJob() {
    if (!state.job) return;
    try {
      await postJSON('/api/job/cancel', { id: state.job.id });
      setStatus('正在取消…', 'busy');
    } catch (e) { toast('取消失败：' + e.message, 'err'); }
  }

  function updateProductRunning(job) {
    const el = document.querySelector(`#versionList .product-item[data-pid="${job.id}"]`);
    if (!el) return;
    const pct = job.total ? Math.round((job.done || 0) / job.total * 100) : 0;
    const bar = el.querySelector('.product-run i');
    if (bar) bar.style.width = pct + '%';
    const meta = el.querySelector('.product-meta');
    if (meta) meta.innerHTML = `<span class="eng ${job.engine}">${job.engine === 'comfy' ? 'ComfyUI' : job.engine === 'gemini' ? 'Gemini' : '本地'}</span><span>${job.done || 0}/${job.total || 0} 块</span>`;
  }

  function appendLogs(logs) {
    if (!logs || !logs.length) return;
    if (logs.length < state.lastLogCount) state.lastLogCount = 0;
    const fresh = logs.slice(state.lastLogCount);
    state.lastLogCount = logs.length;
    const body = $('#logBody');
    if (!body) return;
    const nearBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 30;
    for (const line of fresh) {
      const div = document.createElement('div');
      const text = String(line);
      div.className = 'line' + (/错误|失败|error|Error/.test(text) ? ' err' : /完成|done|已保存|成功/.test(text) ? ' ok' : /跳过|警告|warn/.test(text) ? ' warn' : '');
      div.textContent = text;
      body.appendChild(div);
    }
    if (nearBottom) body.scrollTop = body.scrollHeight;
  }

  function toggleLog(show) {
    $('#logDrawer').hidden = !show;
  }

  function setStatus(text, kind) {
    $('#statusText').textContent = text;
    const dot = $('#statusDot');
    dot.className = 'status-dot' + (kind ? ' ' + kind : '');
  }

  function updateStatusFromJob(job) {
    if (job.status === 'running' || job.status === 'pending') {
      setStatus(`${job.phase || '换装中'} · ${job.done || 0}/${job.total || 0}`, 'busy');
    }
  }

  function showRunProgress(show, pct, done, total, phase) {
    const box = $('#runProgress');
    const top = $('#statusProgress');
    if (!box) return;
    box.hidden = !show;
    if (top) top.hidden = !show;
    if (show) {
      $('#runFill').style.width = (pct || 0) + '%';
      if (top) $('#statusFill').style.width = (pct || 0) + '%';
      if (phase !== undefined) $('#runPhase').textContent = phase || '换装中…';
      $('#runCountText').textContent = `${done || 0} / ${total || 0}`;
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ============================================================
     动画模式
     ============================================================ */

  function switchMode(mode) {
    if (mode === 'anim' && !state.hasAnim) {
      toast('这套资产没有骨骼文件，不能播放动画', 'err');
      return;
    }
    state.mode = mode;
    $$('#modeSwitch button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    const parts = $('#partsView');
    const anim = $('#animView');
    if (mode === 'parts') {
      AnimView.destroy();
      state.anim = null;
      anim.hidden = true;
      parts.hidden = false;
      renderCenterTitle();
    } else {
      parts.hidden = true;
      anim.hidden = false;
      renderCenterTitle();
      mountAnim();
    }
  }

  async function mountAnim() {
    if (!state.hasAnim || !state.payload) return;
    if (state.animLoading) return;
    state.animLoading = true;
    const host = $('#animView');
    try {
      let info;
      if (state.product && state.productId) {
        info = await api('/api/rig?' + qs({ job: state.productId }));
        if (!info.hasNew) {
          // 成品还在生成，先显示原始动画并提示
          info = await api('/api/rig?' + qs({ key: state.currentKey }));
          toast('成品还在生成，先显示原始动画');
        }
      } else {
        info = await api('/api/rig?' + qs({ key: state.currentKey }));
      }
      if (state.mode !== 'anim') return;
      AnimView.destroy();
      const fr = focusRegion();
      const preferSkin = state.skin || (fr && fr.skin) || undefined;
      state.anim = await AnimView.mount(host, info, {
        skin: preferSkin,
        anim: state.activeAnim,
        onAnim: rememberAnim,
        onReady: (c) => { state.anim = c; },
      });
    } catch (e) {
      console.error(e);
      host.innerHTML = `<div class="empty err">动画加载失败：${esc(e.message)}<br>检查资产是否带 .skel / .json</div>`;
    } finally {
      state.animLoading = false;
    }
  }

  function renderCenterTitle() {
    const el = $('#centerTitle');
    if (!el) return;
    const a = state.asset;
    if (!a) { el.textContent = '—'; return; }
    if (state.mode === 'anim') {
      const p = state.product ? state.product.displayName : '原始资产';
      el.innerHTML = `<b>${esc(a.name)}</b> <span class="crumb-dim">/</span> 动画演示 <span class="crumb-dim">·</span> ${esc(p)}`;
    } else {
      el.innerHTML = `<b>${esc(a.name)}</b> <span class="crumb-dim">/</span> 部件对比 <span class="crumb-dim">·</span> 选中 ${state.selected.size} 块`;
    }
    updateProductChip();
  }

  /* ============================================================
     引擎设置
     ============================================================ */

  let engineModalSelection = 'mock';

  function openEngineModal() {
    engineModalSelection = state.engine || 'mock';
    selectEngineOption(engineModalSelection);
    const cfg = (state.config && state.config.config) || {};
    $('#comfyUrl').value = (state.engines && state.engines.comfy && state.engines.comfy.url) || cfg.comfy_url || 'http://127.0.0.1:8188';
    const g = state.gemini || (state.config && state.config.gemini) || {};
    const models = g.models || [];
    const sel = $('#geminiModel');
    sel.innerHTML = models.map((m) => `<option value="${esc(m.id)}">${esc(m.label || m.id)}</option>`).join('');
    if (g.model) sel.value = g.model;
    $('#geminiKey').value = '';
    $('#geminiKey').placeholder = g.configured ? ('已保存 ' + (g.masked || '') + '，留空不修改') : 'AIza…';
    setEngineStatus('comfyStatus', state.engines && state.engines.comfy ? (state.engines.comfy.message || '') : '未检测', !!(state.engines && state.engines.comfy && state.engines.comfy.available));
    setEngineStatus('geminiStatus', g.configured ? '已配置 Key，模型：' + (g.model || '') : '尚未配置 API Key', !!g.configured);
    $('#engineModal').hidden = false;
  }

  function selectEngineOption(engine) {
    engineModalSelection = engine;
    $$('#engineList .engine-option').forEach((b) => b.classList.toggle('active', b.dataset.engine === engine));
    $('#comfyConfig').hidden = engine !== 'comfy';
    $('#geminiConfig').hidden = engine !== 'gemini';
  }

  function setEngineStatus(id, text, ok) {
    const el = $('#' + id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'engine-status-line' + (ok === true ? ' ok' : ok === false ? ' warn' : '');
  }

  async function testComfy() {
    const url = $('#comfyUrl').value.trim();
    setEngineStatus('comfyStatus', '正在连接 ' + url + ' …', null);
    try {
      const j = await postJSON('/api/comfy/test', { url });
      setEngineStatus('comfyStatus', j.message || (j.ok ? '连接成功' : '连接失败'), !!j.ok);
    } catch (e) { setEngineStatus('comfyStatus', '连接失败：' + e.message, false); }
  }

  async function testGemini() {
    const apiKey = $('#geminiKey').value.trim();
    const model = $('#geminiModel').value;
    setEngineStatus('geminiStatus', '正在测试…', null);
    try {
      const j = await postJSON('/api/gemini/test', { apiKey, model });
      setEngineStatus('geminiStatus', j.message || (j.passed ? '测试通过' : '测试失败'), !!j.passed);
    } catch (e) { setEngineStatus('geminiStatus', '测试失败：' + e.message, false); }
  }

  async function saveEngine() {
    const body = {
      activeEngine: engineModalSelection,
      comfyUrl: $('#comfyUrl').value.trim(),
      geminiModel: $('#geminiModel').value,
    };
    const key = $('#geminiKey').value.trim();
    if (key) body.geminiApiKey = key;
    try {
      await postJSON('/api/settings', body);
      const [cfg, engines] = await Promise.all([api('/api/config'), api('/api/engines')]);
      state.config = cfg;
      state.gemini = cfg.gemini || {};
      state.engines = engines;
      state.engine = engineModalSelection;
      updateEnginePill();
      if ($('#engineNote')) $('#engineNote').textContent = engineLabel(state.engine);
      updateRunDock();
      closeModal('engineModal');
      toast('引擎已切换：' + engineLabel(state.engine), 'ok');
    } catch (e) { toast('保存失败：' + e.message, 'err', 4000); }
  }

  /* ============================================================
     弹窗 / 图片
     ============================================================ */

  function closeModal(id) {
    const el = $('#' + id);
    if (el) el.hidden = true;
  }

  function openImage(url, meta) {
    $('#imageModalImg').src = url;
    $('#imageModalMeta').textContent = meta || '';
    $('#imageModal').hidden = false;
  }

  /* 让复制按钮工作 */
  document.addEventListener('click', async (e) => {
    if (e.target.id !== 'btnCopyPrompt') return;
    try {
      await navigator.clipboard.writeText($('#promptPre').textContent || '');
      toast('已复制', 'ok');
    } catch (err) { toast('复制失败，请手动选择文本', 'err'); }
  });

  /* ============================================================
     对外接口
     ============================================================ */

  async function openDocId(docId, versionId) {
    const j = await api('/api/doc?' + qs({ id: docId }));
    if (!j.doc) throw new Error('换装文件不存在');
    state.doc = j.doc;
    state.docId = j.doc.id;
    const versions = [...(j.doc.versions || [])].sort((a, b) => String(b.id).localeCompare(String(a.id)));
    const v = versionId || (versions[0] && versions[0].id) || '';
    await openWorkspace(j.doc.source.key, { productId: v || '' });
  }

  async function init(opts = {}) {
    Object.assign(hooks, opts || {});
    bindChrome();
    await boot();
    const p = new URLSearchParams(location.search);
    const docId = p.get('doc');
    const v = p.get('v') || '';
    if (docId) {
      try { await openDocId(docId, v); } catch (e) { toast('恢复换装文件失败：' + e.message, 'err'); }
    }
  }

  return {
    init,
    openKey: (key, opts) => openWorkspace(key, opts),
    openDocId,
    showLibrary,
    showStudio,
    refreshLibrary: async () => {
      const lib = await api('/api/library');
      state.productsAll = lib.items || [];
      return state.productsAll;
    },
    refreshDoc,
    refreshProducts,
    openEngineModal,
    ask: openAsk,
    toast,
    state,
    setHooks: (h) => Object.assign(hooks, h || {}),
  };
})();

export default Studio;
