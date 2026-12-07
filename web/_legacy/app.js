/* Spine Reskin Studio 前端逻辑 */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

const state = {
  groups: [],
  assets: [],
  currentKey: null,
  payload: null,
  selected: new Set(),
  engine: 'mock',
  partFilter: '',
  skinFilter: '',
  job: null,
  pollTimer: null,
  logLines: 0,
  comfy: null,
  gemini: null,
  geminiCfg: null,
  library: [],
  view: 'workbench',
};

/* ------------------------------------------------ 基础 */

function log(text, cls = '') {
  const body = $('#consoleBody');
  const line = document.createElement('div');
  line.className = 'line ' + cls;
  line.textContent = text;
  body.appendChild(line);
  state.logLines++;
  while (body.childElementCount > 400) body.removeChild(body.firstChild);
  body.scrollTop = body.scrollHeight;
}

async function api(path, options = {}) {
  const res = await fetch(path, options);
  let data = {};
  try { data = await res.json(); } catch (_) {}
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `${res.status} ${res.statusText}`);
  }
  return data;
}

function fmt(n) { return n.toLocaleString('zh-CN'); }

/* ------------------------------------------------ 资产 */

async function loadAssets() {
  const tree = $('#assetTree');
  tree.innerHTML = '<div class="empty">正在扫描…</div>';
  try {
    const data = await api('/api/assets');
    state.groups = data.groups || [];
    state.assets = state.groups.flatMap(g => g.items);
    $('#assetCount').textContent = data.count;
    $('#rootPath').textContent = data.root;
    log(`扫描完成：${data.count} 个资产`, 'ok');
    renderAssets();
  } catch (e) {
    tree.innerHTML = `<div class="empty err">扫描失败：${e.message}</div>`;
    log('扫描失败：' + e.message, 'err');
  }
}

function renderAssets() {
  const tree = $('#assetTree');
  const q = ($('#assetSearch').value || '').trim().toLowerCase();
  tree.innerHTML = '';
  let shown = 0;

  for (const g of state.groups) {
    const items = g.items.filter(a =>
      !q || a.name.toLowerCase().includes(q) || a.key.toLowerCase().includes(q));
    if (!items.length) continue;
    shown += items.length;

    const groupEl = document.createElement('div');
    groupEl.className = 'asset-group';
    const title = document.createElement('div');
    title.className = 'group-title';
    title.innerHTML = `<b>${g.name || '其他'}</b><span class="num">${items.length}</span>`;
    groupEl.appendChild(title);

    for (const a of items) {
      const el = document.createElement('div');
      el.className = 'asset-item' + (state.currentKey === a.key ? ' active' : '');
      el.innerHTML = `<i class="ico"></i><span title="${a.key}">${a.name}</span>`;
      el.onclick = () => openAsset(a.key);
      groupEl.appendChild(el);
    }
    tree.appendChild(groupEl);
  }
  if (!shown) tree.innerHTML = '<div class="empty">没有匹配的资产</div>';
}

async function openAsset(key) {
  if (state.currentKey === key && state.payload) return;
  state.skinFilter = '';
  state.partFilter = '';
  log(`载入 ${key} …`, 'dim');
  const t0 = performance.now();
  try {
    const data = await api('/api/asset?key=' + encodeURIComponent(key));
    state.payload = data;
    state.currentKey = key;
    state.selected = new Set(data.regions.map(r => r.index));
    state.partFilter = '';

    $('#currentAsset').textContent = data.asset.name;
    $('#stageInfo').textContent =
      `${data.page.texture} · ${data.page.width}×${data.page.height} · ${data.regions.length} 块 · ${data.asset.skel ? 'skel' : 'json'}`;

    renderStage();
    buildPartFilter();
    buildSkinFilter();
    renderGrid();
    updateCounts();
    renderAssets();

    const cost = Math.round(performance.now() - t0);
    log(`载入完成：${data.regions.length} 块，用时 ${cost}ms`, 'ok');
    if (data.warnings && data.warnings.length) {
      data.warnings.slice(0, 5).forEach(w => log('警告：' + w, 'dim'));
    }
    $('#btnRun').disabled = false;
  } catch (e) {
    log('载入失败：' + e.message, 'err');
  }
}

/* ------------------------------------------------ 舞台 */

function renderStage() {
  const canvas = $('#stageCanvas');
  canvas.innerHTML = '';
  const img = document.createElement('img');
  img.src = '/media/page?key=' + encodeURIComponent(state.currentKey);
  img.alt = state.payload.asset.name;
  canvas.appendChild(img);

  // 滚轮缩放
  let scale = 1;
  canvas.onwheel = (e) => {
    e.preventDefault();
    scale = Math.max(0.2, Math.min(6, scale * (e.deltaY > 0 ? 0.9 : 1.1)));
    img.style.transform = `scale(${scale})`;
  };
  let dragging = false, sx = 0, sy = 0, tx = 0, ty = 0;
  canvas.onmousedown = (e) => { dragging = true; sx = e.clientX - tx; sy = e.clientY - ty; };
  window.addEventListener('mouseup', () => dragging = false);
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    tx = e.clientX - sx; ty = e.clientY - sy;
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
  });
}

/* ------------------------------------------------ 区域网格 */

function buildPartFilter() {
  const counts = new Map();
  for (const r of state.payload.regions) {
    counts.set(r.part, (counts.get(r.part) || 0) + 1);
  }
  const entries = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 7);
  const wrap = $('#partFilter');
  wrap.innerHTML = '<button class="seg-item active" data-part="">全部</button>';
  for (const [part, n] of entries) {
    const b = document.createElement('button');
    b.className = 'seg-item';
    b.dataset.part = part;
    b.textContent = `${part} ${n}`;
    wrap.appendChild(b);
  }
  wrap.onclick = (e) => {
    const btn = e.target.closest('.seg-item');
    if (!btn) return;
    $$('.seg-item', wrap).forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.partFilter = btn.dataset.part || '';
    applyFilter();
  };
}

function buildSkinFilter() {
  const counts = new Map();
  for (const r of state.payload.regions) {
    const s = r.skin || '';
    counts.set(s, (counts.get(s) || 0) + 1);
  }
  const sel = $('#skinSelect');
  sel.innerHTML = '';

  const all = document.createElement('option');
  all.value = '';
  all.textContent = `全部皮肤（${state.payload.regions.length}）`;
  sel.appendChild(all);

  const entries = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  for (const [skin, n] of entries) {
    if (!skin) continue;
    const opt = document.createElement('option');
    opt.value = skin;
    opt.textContent = `${skin} 套（${n} 块）`;
    sel.appendChild(opt);
  }

  sel.value = '';
  sel.onchange = () => {
    const v = sel.value;
    state.skinFilter = v;
    if (v) {
      // 选中该皮肤的全部块，方便"只换这一套"
      const ids = state.payload.regions.filter(r => (r.skin || '') === v).map(r => r.index);
      state.selected = new Set(ids);
      for (const card of $('#regionGrid').children) {
        const r = card._region;
        if (r) card.classList.toggle('selected', state.selected.has(r.index));
      }
      log(`已切换到皮肤「${v}」，选中 ${ids.length} 块`, 'dim');
    }
    applyFilter();
    updateCounts();
  };
}

function renderGrid() {
  const grid = $('#regionGrid');
  grid.innerHTML = '';
  const frag = document.createDocumentFragment();

  for (const r of state.payload.regions) {
    const card = document.createElement('div');
    card.className = 'region-card' + (state.selected.has(r.index) ? ' selected' : '');
    card.dataset.i = r.index;
    card._region = r;
    card.innerHTML = `
      <img loading="lazy" alt="${r.name}"
           src="/media/thumb?key=${encodeURIComponent(state.currentKey)}&i=${r.regionIndex}">
      <span class="rc-part">${r.part}</span>
      <span class="rc-label">${r.name} · ${r.w}×${r.h}</span>`;
    card.onclick = () => toggle(r.index);
    card.ondblclick = (e) => { e.preventDefault(); showModal(r); };
    frag.appendChild(card);
  }
  grid.appendChild(frag);
}

function applyFilter() {
  const q = ($('#regionSearch').value || '').trim().toLowerCase();
  for (const card of $('#regionGrid').children) {
    const r = card._region;
    if (!r) continue;
    const hitQ = !q || r.name.toLowerCase().includes(q) || r.part.includes(q) ||
                 (r.skin || '').toLowerCase().includes(q);
    const hitP = !state.partFilter || r.part === state.partFilter;
    const hitS = !state.skinFilter || (r.skin || '') === state.skinFilter;
    card.style.display = (hitQ && hitP && hitS) ? '' : 'none';
  }
}

function toggle(i) {
  if (state.selected.has(i)) state.selected.delete(i);
  else state.selected.add(i);
  const card = $(`#regionGrid [data-i="${i}"]`);
  if (card) card.classList.toggle('selected', state.selected.has(i));
  updateCounts();
}

function updateCounts() {
  const total = state.payload ? state.payload.regions.length : 0;
  $('#selCount').textContent = state.selected.size;
  $('#totalCount').textContent = total;
  $('#regionSummary').textContent = state.payload
    ? `${total} 块 · 已选 ${state.selected.size}`
    : '—';
  $('#btnRun').disabled = !state.payload || state.selected.size === 0 || isRunning();
}

function isRunning() {
  return state.job && (state.job.status === 'running' || state.job.status === 'pending');
}

/* ------------------------------------------------ 弹窗 */

function showModal(r) {
  $('#modalImg').src = `/media/region?key=${encodeURIComponent(state.currentKey)}&i=${r.regionIndex}`;
  $('#modalMeta').textContent =
    `${r.name}　部位：${r.part}${r.skin ? '　皮肤：' + r.skin : ''}　尺寸：${r.w}×${r.h}　原始：${r.ow}×${r.oh}　坐标：${r.x},${r.y}${r.rotate ? '　旋转：' + r.rotate + '°' : ''}`;
  $('#modal').hidden = false;
}

$('#modalClose').onclick = () => { $('#modal').hidden = true; };
$('#modal').onclick = (e) => { if (e.target.id === 'modal') $('#modal').hidden = true; };

/* ------------------------------------------------ 引擎 */

async function loadEngines() {
  try {
    const data = await api('/api/engines');
    state.comfy = data.comfy;
    state.gemini = data.gemini;
    const pill = $('#enginePill');
    pill.className = 'engine-pill ' + (data.comfy.available ? 'on' : 'off');
    pill.querySelector('span').textContent = data.comfy.available ? 'ComfyUI 已连接' : 'ComfyUI 未启动';
    renderEngineStatus();
  } catch (e) {
    log('引擎检测失败：' + e.message, 'err');
  }
}

async function loadGeminiConfig() {
  try {
    const cfg = await api('/api/config');
    state.geminiCfg = cfg.gemini;
    const sel = $('#geminiModel');
    sel.innerHTML = '';
    for (const m of cfg.gemini.models) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = m.label;
      sel.appendChild(o);
    }
    sel.value = cfg.gemini.model;
    if (cfg.gemini.configured) {
      $('#geminiKey').placeholder = '已保存：' + cfg.gemini.masked + '（重新填写可覆盖）';
      $('#geminiStatus').className = 'engine-status ok';
      $('#geminiStatus').textContent = 'Key 已保存（' + cfg.gemini.masked + '），可以直接开始换皮。';
    }
  } catch (e) {
    log('读取 Gemini 配置失败：' + e.message, 'err');
  }
}

function renderEngineStatus() {
  const el = $('#engineStatus');
  if (state.engine === 'mock') {
    el.className = 'engine-status ok';
    el.textContent = '本地材质引擎就绪：按预设做色相/材质重映射，保留原 alpha。';
  } else if (state.engine === 'comfy') {
    if (state.comfy) {
      if (state.comfy.available && state.comfy.workflow) {
        el.className = 'engine-status ok';
        el.textContent = `${state.comfy.message}　Qwen 工作流就绪　送图上限 1024px`;
      } else if (state.comfy.available) {
        el.className = 'engine-status warn';
        el.textContent = `ComfyUI 已连接，但 ${state.comfy.workflowMessage}`;
      } else {
        el.className = 'engine-status bad';
        el.textContent = `未连接 ${state.comfy.url}，请先启动 ComfyUI。`;
      }
    }
  } else if (state.engine === 'gemini') {
    const g = state.gemini;
    if (g && g.available) {
      el.className = 'engine-status ok';
      el.textContent = `云端 AI 就绪 · ${g.model} · 每块约 3~8 秒`;
    } else {
      el.className = 'engine-status warn';
      el.textContent = '还没有配置 Gemini API Key，填在下面就能用。';
    }
  }
}

/* ------------------------------------------------ 风格 */

const STYLE_TEXT = {
  '暗黑金属': '深色金属质感，冷灰蓝高光，边缘有磨损和划痕，整体压暗',
  '冰霜': '冰蓝色调，表面覆盖薄霜与冰晶，高光偏青白',
  '烈焰': '暗红到橙黄的渐变，边缘有灼烧痕迹，高光偏暖',
  '黄金': '暖金色调，金属高光强烈，表面细腻拉丝纹理',
  '毒沼': '暗绿与黄绿的浑浊色调，表面有黏稠质感和斑点',
  '水墨': '低饱和水墨质感，边缘柔和晕染，墨黑灰白为主',
  'Q版糖果': '高饱和糖果色，明快干净，边缘圆润',
  '赛博霓虹': '深色底配青紫霓虹高光，表面有电路纹理和发光边缘',
  '原样': '',
};

async function initStyles() {
  try {
    const cfg = await api('/api/config');
    const sel = $('#stylePreset');
    sel.innerHTML = '';
    for (const name of cfg.presets) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      sel.appendChild(opt);
    }
    sel.value = '暗黑金属';
    sel.onchange = () => {
      $('#styleCustom').value = STYLE_TEXT[sel.value] || '';
    };
    $('#styleCustom').value = STYLE_TEXT['暗黑金属'];
  } catch (e) {
    log('读取预设失败：' + e.message, 'err');
  }
}

/* ------------------------------------------------ 任务 */

function collectPartPrompts() {
  const out = {};
  $$('#partPrompts textarea').forEach(t => {
    const v = (t.value || '').trim();
    if (v) out[t.dataset.group] = v;
  });
  return out;
}

async function submitJob() {
  if (!state.payload || !state.selected.size) return;
  const body = {
    key: state.currentKey,
    regions: Array.from(state.selected),
    engine: state.engine,
    preset: $('#stylePreset').value,
    style: $('#styleCustom').value.trim() || STYLE_TEXT[$('#stylePreset').value] || '',
    pad: Number($('#padRange').value),
    keepAlpha: $('#keepAlpha').checked,
    partPrompts: collectPartPrompts(),
  };

  $('#btnRun').disabled = true;
  $('#result').hidden = true;
  $('#progress').hidden = false;
  $('#progressFill').style.width = '0%';
  $('#progressPhase').textContent = '提交任务…';
  $('#progressCount').textContent = `0 / ${body.regions.length}`;

  if (state.engine === 'comfy') {
    const n = body.regions.length;
    const est = Math.max(1, Math.round(n * 25 / 60));
    log(`AI 重绘模式：${n} 块，预计约 ${est} 分钟（每块 20~30 秒，送图上限 1024px）`, 'warn');
    log('建议先小批量试跑一批，确认风格和方向对了再放大范围。', 'dim');
  } else if (state.engine === 'gemini') {
    const n = body.regions.length;
    const est = Math.max(1, Math.round(n * 6 / 60));
    log(`Gemini 云端重绘：${n} 块，预计约 ${est} 分钟（每块 3~8 秒）`, 'warn');
  }

  try {
    const data = await api('/api/job', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    state.job = data.job;
    log(`任务已创建：${state.job.id}，共 ${body.regions.length} 块，引擎 ${body.engine}`, 'ok');
    startPoll();
  } catch (e) {
    log('提交失败：' + e.message, 'err');
    $('#progressPhase').textContent = '提交失败';
    $('#btnRun').disabled = false;
  }
}

function startPoll() {
  stopPoll();
  state.pollTimer = setInterval(pollJob, 600);
}

function stopPoll() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

async function pollJob() {
  if (!state.job) return;
  try {
    const data = await api('/api/job?id=' + encodeURIComponent(state.job.id));
    const job = data.job;
    state.job = job;

    const pct = job.total ? Math.round(job.done / job.total * 100) : 0;
    $('#progressFill').style.width = pct + '%';
    $('#progressPhase').textContent = job.phase;
    $('#progressCount').textContent = `${job.done} / ${job.total}`;

    // 增量日志
    if (job.logs && job.logs.length > (state._logSeen || 0)) {
      for (let i = state._logSeen || 0; i < job.logs.length; i++) {
        const line = job.logs[i];
        const cls = /ERROR/.test(line) ? 'err' : /完成|已写出/.test(line) ? 'ok' : 'dim';
        log(line, cls);
      }
      state._logSeen = job.logs.length;
    }

    if (job.status === 'done') {
      stopPoll();
      state._logSeen = 0;
      showResult(job);
      updateCounts();
    } else if (job.status === 'error') {
      stopPoll();
      state._logSeen = 0;
      log('任务失败：' + job.error, 'err');
      $('#progressPhase').textContent = '失败';
      updateCounts();
    } else if (job.status === 'cancelled') {
      stopPoll();
      updateCounts();
    }
  } catch (e) {
    stopPoll();
    log('轮询失败：' + e.message, 'err');
    updateCounts();
  }
}

function showResult(job) {
  $('#result').hidden = false;
  const t = Date.now();
  const src = state.payload ? state.payload.asset : {};
  $('#resultCompare').src = job.files.compare + '&t=' + t;
  $('#dlPng').href = job.files.png + '&t=' + t;
  $('#dlPng').download = `${src.name || 'reskin'}_reskin.png`;
  $('#dlAtlas').href = job.files.atlas + '&t=' + t;
  $('#dlAtlas').download = `${src.name || 'reskin'}.atlas`;
  $('#dlPreview').href = job.files.preview + '&t=' + t;
  $('#dlPreview').download = `${src.name || 'reskin'}_preview.png`;
  $('#btnAnim').href = `compare.html?job=${encodeURIComponent(job.id)}`;
  $('#dlZip').href = `/api/library/export?id=${encodeURIComponent(job.id)}`;
  $('#resultIdentity').innerHTML =
    `成品 <b>${esc(job.id)}</b> · 来源 <b>${esc(src.skel || src.json || '—')}</b> · Spine ${esc(src.spineVersion || '?')} · ${job.done} 块已重绘`;
  log(`完成，用时 ${job.elapsed}s`, 'ok');
  loadLibrary();
}

/* ------------------------------------------------ 成品库 */

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts) * 1000);
  if (isNaN(d.getTime())) return '—';
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtDur(s) {
  if (!s) return '—';
  const v = Number(s);
  if (v < 60) return Math.round(v) + ' 秒';
  const m = v / 60;
  if (m < 60) return (Math.round(m * 10) / 10) + ' 分钟';
  return (Math.round(m / 6) / 10) + ' 小时';
}

function switchView(name) {
  state.view = name;
  $$('.view-tab').forEach(t => t.classList.toggle('active', t.dataset.view === name));
  $('#viewWorkbench').hidden = name !== 'workbench';
  $('#viewLibrary').hidden = name !== 'library';
  if (name === 'library') loadLibrary();
}

async function loadLibrary() {
  try {
    const data = await api('/api/library');
    state.library = data.items || [];
    $('#libCount').textContent = data.count;
    $('#libTotal').textContent = data.count + ' 件';
    buildLibGroups();
    renderLibrary();
  } catch (e) {
    $('#libGrid').innerHTML = `<div class="empty err">读取失败：${esc(e.message)}</div>`;
  }
}

function buildLibGroups() {
  const sel = $('#libGroup');
  const cur = sel.value;
  const groups = new Set();
  for (const it of state.library) {
    if (it.source && it.source.group) groups.add(it.source.group);
  }
  sel.innerHTML = '<option value="">全部分组</option>';
  for (const g of Array.from(groups).sort()) {
    const o = document.createElement('option');
    o.value = g;
    o.textContent = g;
    sel.appendChild(o);
  }
  if (cur && groups.has(cur)) sel.value = cur;
}

function renderLibrary() {
  const grid = $('#libGrid');
  const q = ($('#libSearch').value || '').trim().toLowerCase();
  const eng = $('#libEngine').value;
  const grp = $('#libGroup').value;

  const items = state.library.filter(it => {
    const hay = [it.displayName, it.source?.name, it.source?.skel, it.source?.json,
                 it.source?.key, it.note].filter(Boolean).join(' ').toLowerCase();
    if (q && !hay.includes(q)) return false;
    if (eng && (it.work?.engine || '') !== eng) return false;
    if (grp && (it.source?.group || '') !== grp) return false;
    return true;
  });

  if (!items.length) {
    grid.innerHTML = '<div class="empty">没有匹配的成品。去「换皮」跑一个吧。</div>';
    return;
  }

  grid.innerHTML = '';
  for (const it of items) grid.appendChild(buildLibCard(it));
}

function buildLibCard(it) {
  const src = it.source || {};
  const work = it.work || {};
  const running = it.status === 'running' || it.status === 'pending';
  const engineLabel = work.engine === 'comfy' ? 'ComfyUI' : work.engine === 'mock' ? '本地材质' : '—';
  const skelName = src.skel || src.json || '—';
  const canvas = src.canvas || [];
  const pct = it.progress && it.progress.total
    ? Math.round(it.progress.done / it.progress.total * 100) : 0;

  const card = document.createElement('article');
  card.className = 'lib-card' + (running ? ' running' : '');
  card.dataset.id = it.id;
  card.innerHTML = `
    <div class="lib-thumb">
      ${running
        ? `<div class="lib-run"><b>${pct}%</b><span>${esc(it.progress?.phase || '处理中')}</span></div>`
        : `<img loading="lazy" src="${it.urls?.thumb || ''}" alt="" onerror="this.style.visibility='hidden'">`}
      <span class="lib-badge ${work.engine || ''}">${engineLabel}</span>
    </div>
    <div class="lib-body">
      <h3 class="lib-name" title="双击改名">${esc(it.displayName)}</h3>
      <div class="lib-source">
        <span class="lib-src-tag">来源骨架</span>
        <b>${esc(skelName)}</b>
        <i>Spine ${esc(src.spineVersion || '?')}</i>
      </div>
      <div class="lib-src2">${esc(src.group || '—')} / ${esc(src.name || '—')}${canvas[0] ? ` · 图集 ${canvas[0]}×${canvas[1]}` : ''}</div>
      <div class="lib-meta">
        <span>${work.processed ?? '—'}${work.totalRegions ? ' / ' + work.totalRegions : ''} 块</span>
        <span>${fmtDur(work.seconds)}</span>
        <span>${fmtTime(work.finishedAt)}</span>
      </div>
      <div class="lib-actions">
        ${running ? '' : `
        <a class="btn primary sm" href="${it.urls.anim}" target="_blank">动画对比</a>
        <a class="btn primary sm" href="${it.urls.zip}">导出 Cocos/Unity</a>
        <button class="btn ghost sm" data-act="rename">改名</button>
        <button class="btn ghost sm" data-act="reveal">目录</button>
        <button class="btn ghost sm danger" data-act="delete">删除</button>`}
      </div>
    </div>`;

  if (!running) {
    card.querySelector('.lib-name').ondblclick = () => renameItem(it);
    card.querySelectorAll('[data-act]').forEach(btn => {
      btn.onclick = () => {
        const act = btn.dataset.act;
        if (act === 'rename') renameItem(it);
        else if (act === 'reveal') revealItem(it);
        else if (act === 'delete') deleteItem(it);
      };
    });
  }
  return card;
}

async function renameItem(it) {
  const name = prompt('成品名（导出时作为文件名，别带 \\ / : * ? " < > |）', it.displayName);
  if (!name || name.trim() === it.displayName) return;
  try {
    await api('/api/library/rename', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: it.id, displayName: name.trim() }),
    });
    log(`已改名：${name.trim()}`, 'ok');
    loadLibrary();
  } catch (e) {
    alert('改名失败：' + e.message);
  }
}

async function revealItem(it) {
  try {
    await api('/api/library/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: it.id }),
    });
  } catch (e) {
    alert('打开目录失败：' + e.message);
  }
}

async function deleteItem(it) {
  if (!confirm(`删除成品「${it.displayName}」？\n磁盘上的贴图、atlas、meta 会一起删掉，不可恢复。`)) return;
  try {
    await api('/api/library/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: it.id }),
    });
    log(`已删除：${it.displayName}`, 'dim');
    loadLibrary();
  } catch (e) {
    alert('删除失败：' + e.message);
  }
}

/* ------------------------------------------------ 事件绑定 */

$('#assetSearch').oninput = renderAssets;
$('#regionSearch').oninput = applyFilter;

$('#btnRefresh').onclick = () => {
  log('重新扫描资产目录…', 'dim');
  loadAssets();
};

$('#btnClearLog').onclick = () => { $('#consoleBody').innerHTML = ''; };

$$('[data-select]').forEach(btn => {
  btn.onclick = () => {
    if (!state.payload) return;
    const mode = btn.dataset.select;
    if (mode === 'all') {
      state.selected = new Set(state.payload.regions.map(r => r.index));
    } else if (mode === 'none') {
      state.selected.clear();
    } else {
      const next = new Set();
      for (const r of state.payload.regions) {
        if (!state.selected.has(r.index)) next.add(r.index);
      }
      state.selected = next;
    }
    for (const card of $('#regionGrid').children) {
      const i = Number(card.dataset.i);
      card.classList.toggle('selected', state.selected.has(i));
    }
    updateCounts();
  };
});

$$('.engine-card').forEach(card => {
  card.onclick = () => {
    $$('.engine-card').forEach(c => c.classList.remove('active'));
    card.classList.add('active');
    state.engine = card.dataset.engine;
    renderEngineStatus();
    $('#geminiBox').hidden = state.engine !== 'gemini';
  };
});

/* ---- Gemini 设置 ---- */
$('#btnSaveKey').onclick = async () => {
  const key = ($('#geminiKey').value || '').trim();
  const model = $('#geminiModel').value;
  if (!key && !model) return;
  try {
    const body = { geminiModel: model };
    if (key) body.geminiApiKey = key;
    const r = await api('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    $('#geminiKey').value = '';
    if (r.gemini.configured) {
      $('#geminiKey').placeholder = '已保存：' + r.gemini.masked + '（重新填写可覆盖）';
      $('#geminiStatus').className = 'engine-status ok';
      $('#geminiStatus').textContent = '已保存（' + r.gemini.masked + '）。点「测试连接」确认能不能调通。';
      log('Gemini Key 已保存到本机 config.json', 'ok');
    } else {
      $('#geminiStatus').className = 'engine-status warn';
      $('#geminiStatus').textContent = '已清空 API Key。';
    }
    loadEngines();
  } catch (e) {
    $('#geminiStatus').className = 'engine-status bad';
    $('#geminiStatus').textContent = '保存失败：' + e.message;
  }
};

$('#btnTestGemini').onclick = async () => {
  const key = ($('#geminiKey').value || '').trim();
  const el = $('#geminiStatus');
  el.className = 'engine-status warn';
  el.textContent = '正在调用 Gemini 测试…（会真实发一次请求）';
  try {
    const r = await api('/api/gemini/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: key || undefined, model: $('#geminiModel').value }),
    });
    el.className = 'engine-status ' + (r.passed ? 'ok' : 'bad');
    el.textContent = r.message;
    log('Gemini 测试：' + (r.passed ? '通过' : r.message), r.passed ? 'ok' : 'err');
  } catch (e) {
    el.className = 'engine-status bad';
    el.textContent = '测试失败：' + e.message;
  }
};

$('#geminiModel').onchange = async () => {
  try {
    await api('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ geminiModel: $('#geminiModel').value }),
    });
    log('Gemini 模型已切换为 ' + $('#geminiModel').value, 'dim');
  } catch (e) {
    log('切换模型失败：' + e.message, 'err');
  }
};

$('#padRange').oninput = (e) => { $('#padValue').textContent = e.target.value + 'px'; };
$('#btnRun').onclick = submitJob;

/* ---- 视图切换 / 成品库 ---- */
$$('.view-tab').forEach(t => { t.onclick = () => switchView(t.dataset.view); });
$('#libSearch').oninput = renderLibrary;
$('#libEngine').onchange = renderLibrary;
$('#libGroup').onchange = renderLibrary;
$('#btnToLibrary').onclick = () => switchView('library');
$('#viewLibrary').addEventListener('dragover', e => e.preventDefault());

$('#btnPartToggle').onclick = () => {
  const box = $('#partPrompts');
  const show = box.hidden;
  box.hidden = !show;
  $('#btnPartToggle').textContent = show ? '收起' : '展开';
};

/* ------------------------------------------------ 启动 */

(async function boot() {
  log('Spine Reskin Studio 启动', 'ok');
  await initStyles();
  await loadAssets();
  await loadEngines();
  await loadGeminiConfig();
  setInterval(loadEngines, 15000);

  // 支持 ?asset=角色/hafvin_cpi 直达
  const want = new URLSearchParams(location.search).get('asset');
  if (want && state.assets.some(a => a.key === want)) {
    openAsset(want);
  }

  // 支持 ?view=library 直接打开成品库
  if (new URLSearchParams(location.search).get('view') === 'library') {
    switchView('library');
  } else {
    loadLibrary();
  }
})();
