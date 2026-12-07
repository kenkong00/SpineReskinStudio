/* ============================================================
   App 外壳：浏览 / 文件库 / 换装工具
   ============================================================ */
import Studio from './studio.js';
import { BrowseView } from './browse-view.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const state = {
  view: 'browse',
  docs: [],
  docSearch: '',
  docSort: 'updated',
  libraryPath: '',
  currentDocId: '',
};

let browse = null;
let toastTimer = null;

function toast(msg, isErr = false, ms = 2800) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.className = 'toast' + (isErr ? ' err' : ' ok');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

function fmtDate(t) {
  if (!t) return '—';
  const d = new Date(Number(t) * 1000);
  if (isNaN(d.getTime())) return '—';
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ---------------------------------------------------------------- 视图 */
function setView(view, opts = {}) {
  state.view = view;
  $('#app').dataset.view = view;
  $('#viewBrowse').hidden = view !== 'browse';
  $('#viewLibrary').hidden = view !== 'library';
  $('#viewStudio').hidden = view !== 'studio';
  $$('.navbtn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $('#topSearchWrap').hidden = view !== 'browse';
  if (view === 'browse') {
    $('#crumb').innerHTML = '<span class="crumb-dim">资源库</span>';
    if (browse) browse.show();
  } else if (view === 'library') {
    $('#crumb').innerHTML = `<span class="crumb-dim">文件库</span><i>/</i><b>${state.docs.length} 个换装文件</b>`;
  }
  if (view !== 'studio' && !opts.keepDoc) {
    // 离开工作台时保留当前打开的文件，方便切回来
  }
}

/* ---------------------------------------------------------------- 文件库 */
async function refreshDocs() {
  try {
    const res = await fetch('/api/docs', { cache: 'no-store' });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '读取失败');
    state.docs = data.items || [];
    $('#navDocCount').textContent = state.docs.length;
    renderDocs();
    if (state.view === 'library') {
      $('#crumb').innerHTML = `<span class="crumb-dim">文件库</span><i>/</i><b>${state.docs.length} 个换装文件</b>`;
    }
    return state.docs;
  } catch (e) {
    $('#docGrid').innerHTML = `<div class="doc-empty"><h3>文件库读取失败</h3><p>${esc(e.message)}</p></div>`;
    return [];
  }
}

function filteredDocs() {
  let items = state.docs.slice();
  const q = state.docSearch.trim().toLowerCase();
  if (q) {
    items = items.filter((d) => (
      (d.name || '') + ' ' + ((d.source && d.source.name) || '') + ' ' + ((d.source && d.source.group) || '')
    ).toLowerCase().includes(q));
  }
  if (state.docSort === 'name') items.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'));
  else if (state.docSort === 'created') items.sort((a, b) => Number(b.created || 0) - Number(a.created || 0));
  else items.sort((a, b) => Number(b.updated || 0) - Number(a.updated || 0));
  return items;
}

function renderDocs() {
  const host = $('#docGrid');
  const items = filteredDocs();
  $('#docCount').textContent = state.docs.length;
  $('#docRoot').textContent = state.libraryPath || 'work/library';
  if (!items.length) {
    host.innerHTML = `<div class="doc-empty">
      <h3>${state.docs.length ? '没有匹配的换装文件' : '文件库还是空的'}</h3>
      <p>${state.docs.length ? '换个关键词试试。' : '去「浏览」里选一个 Spine，用换装工具打开并生成成品，保存后这里才会出现文件。<br>原始素材不会出现在这里。'}</p>
      ${state.docs.length ? '' : '<button class="btn primary" id="btnEmptyBrowse">去浏览素材</button>'}
    </div>`;
    const b = $('#btnEmptyBrowse');
    if (b) b.onclick = () => setView('browse');
    return;
  }
  host.innerHTML = items.map((d) => {
    const src = d.source || {};
    const cover = d.cover ? `style="background-image:url('${d.cover}')"` : '';
    const latest = (d.versions && d.versions[0]) || null;
    const eng = latest ? (latest.engine === 'comfy' ? 'ComfyUI' : latest.engine === 'gemini' ? 'Gemini' : '本地') : '';
    return `<article class="doc-card" data-doc="${esc(d.id)}">
      <div class="doc-cover" ${cover}>
        ${d.versionCount ? `<span class="doc-vers">${d.versionCount} 个成品</span>` : ''}
        <div class="doc-actions">
          <button data-act="rename" title="重命名">✎</button>
          <button data-act="reveal" title="打开目录">▤</button>
          <button data-act="delete" title="删除">×</button>
        </div>
      </div>
      <div class="doc-body">
        <div class="doc-name" title="${esc(d.name)}">${esc(d.name)}</div>
        <div class="doc-src" title="${esc(src.atlasPath || '')}">${esc((src.group ? src.group + ' / ' : '') + (src.name || '—'))}${src.spineVersion ? ' · Spine ' + esc(src.spineVersion) : ''}</div>
        <div class="doc-meta">
          ${eng ? `<span class="tag">${eng}</span>` : ''}
          <span>${latest && latest.processed ? latest.processed + ' 块' : '未生成'}</span>
          <span class="time">${fmtDate(d.updated)}</span>
        </div>
      </div>
    </article>`;
  }).join('');

  $$('#docGrid .doc-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.doc-actions')) return;
      openDocById(card.dataset.doc);
    });
    card.addEventListener('dblclick', () => openDocById(card.dataset.doc));
  });
  $$('#docGrid .doc-actions button').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = b.closest('.doc-card').dataset.doc;
      const doc = state.docs.find((d) => d.id === id);
      if (!doc) return;
      if (b.dataset.act === 'rename') renameDoc(doc);
      else if (b.dataset.act === 'delete') deleteDoc(doc);
      else if (b.dataset.act === 'reveal') postJSON('/api/doc/reveal', { id }).then(() => {}).catch((err) => toast(err.message, true));
    });
  });
}

async function postJSON(url, body) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}

async function openDocById(docId) {
  const doc = state.docs.find((d) => d.id === docId);
  if (!doc) return toast('换装文件不存在', true);
  try {
    setView('studio');
    await Studio.openDocId(docId, (doc.versions && doc.versions[0] && doc.versions[0].id) || '');
    state.currentDocId = docId;
    $('#navStudio').disabled = false;
  } catch (e) {
    toast('打开换装文件失败：' + e.message, true, 5000);
  }
}

async function renameDoc(doc) {
  const name = await Studio.ask({
    title: '重命名换装文件',
    message: '这是文件库里的文件名，里面的成品不会变。',
    input: true,
    value: doc.name,
    okText: '保存名称',
  });
  if (name === null || !name.trim() || name.trim() === doc.name) return;
  try {
    await postJSON('/api/doc/rename', { id: doc.id, name: name.trim() });
    await refreshDocs();
    toast('已重命名');
  } catch (e) { toast('重命名失败：' + e.message, true); }
}

async function deleteDoc(doc) {
  const ok = await Studio.ask({
    title: '删除换装文件',
    message: `会删除「${doc.name}」和它下面的 ${doc.versionCount} 个成品。原始素材不受影响，不能恢复。`,
    okText: '删除整个文件',
    danger: true,
  });
  if (!ok) return;
  try {
    await postJSON('/api/doc/delete', { id: doc.id });
    await refreshDocs();
    if (state.currentDocId === doc.id) {
      state.currentDocId = '';
      setView('library');
    }
    toast('已删除');
  } catch (e) { toast('删除失败：' + e.message, true); }
}

/* ---------------------------------------------------------------- 打开工具 */
async function openAssetTool(asset) {
  if (!asset) return;
  try {
    toast('正在打开换装工具…');
    const data = await postJSON('/api/doc/open', { key: asset.key });
    setView('studio');
    state.currentDocId = data.doc.id;
    $('#navStudio').disabled = false;
    await Studio.openDocId(data.doc.id);
    await refreshDocs();
    if (!data.created) toast('已打开已有的换装文件');
    else toast('已新建换装文件，生成后会存进文件库');
  } catch (e) {
    toast('打开失败：' + e.message, true, 5000);
  }
}

/* ---------------------------------------------------------------- 启动 */
async function boot() {
  // 基础状态
  try {
    const s = await fetch('/api/state').then((r) => r.json());
    if (s.ok) {
      state.libraryPath = s.libraryPath || '';
      $('#navDocCount').textContent = s.docCount || 0;
    }
  } catch (e) { /* 忽略 */ }

  // 顶栏
  $$('.navbtn').forEach((b) => {
    b.addEventListener('click', () => {
      if (b.dataset.view === 'studio') {
        if (state.currentDocId) Studio.showStudio();
        else toast('先从浏览或文件库打开一个换装文件', true);
        return;
      }
      setView(b.dataset.view);
    });
  });
  $('#btnGoBrowse').onclick = () => setView('browse');
  $('#btnRevealLibrary').onclick = () => {
    postJSON('/api/reveal', { path: state.libraryPath || '' }).catch((e) => toast(e.message, true));
  };
  $('#docSearch').addEventListener('input', (e) => {
    state.docSearch = e.target.value;
    renderDocs();
  });
  $('#docSort').addEventListener('change', (e) => {
    state.docSort = e.target.value;
    renderDocs();
  });

  // 全局点击：关闭资源库右键菜单
  document.addEventListener('click', (e) => {
    const menu = $('#libMenu');
    if (menu && !menu.hidden && !e.target.closest('#libMenu')) menu.hidden = true;
  });

  // 浏览版面
  browse = new BrowseView({
    onOpenTool: (asset) => openAssetTool(asset),
    onToast: (msg, isErr) => toast(msg, isErr),
  });
  browse.onMountsChanged = () => refreshDocs();
  await browse.init();
  $('#brGrid').dataset.on = browse.view === 'grid' ? '1' : '0';
  window.__browse = browse;

  // 工作台
  await Studio.init({
    onView: (v) => setView(v, { keepDoc: true }),
    onToast: (msg, isErr) => toast(msg, isErr),
    onDocs: () => refreshDocs(),
  });
  window.__studio = Studio;

  // 文件库
  await refreshDocs();

  // 深链接：?doc=...
  const p = new URLSearchParams(location.search);
  const docId = p.get('doc');
  if (docId) {
    try {
      await openDocById(docId);
      const v = p.get('v');
      if (v) await Studio.openDocId(docId, v);
      setView('studio');
    } catch (e) {
      setView('browse');
    }
  } else {
    setView('browse');
  }
}

boot();
