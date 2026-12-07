/* ============================================================
   浏览版面：资源库树 + 舞台 + 播放条 + 属性 / 动作面板
   移植自 spine简易查看器，接 studio 的文件库
   ============================================================ */
import { Engine, loadSkeleton, pickIdle } from './engine.js';
import { initThumbs, ensureThumb, thumbSrc } from './thumbs.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

const ANIM_CN = {
  idle: '待机', stand: '站立', wait: '等待', walk: '走', run: '跑', jump: '跳',
  attack: '攻击', atk: '攻击', magicattack: '魔法攻击', skill: '技能',
  death: '死亡', die: '死亡', gotattack: '受击', hit: '受击', hurt: '受伤',
  fly: '飞行', spawn: '出场', win: '胜利', lose: '失败', start: '开始',
  loop: '循环', move: '移动', dash: '冲刺', cast: '施法', smash: '重击',
  carry: '抱', clink: '碰杯', photograph: '拍照', dance: '跳舞', sleep: '睡觉',
  eat: '吃', sit: '坐', sad: '难过', happy: '开心', angry: '生气', shy: '害羞',
};

function cnForAnim(name) {
  const lower = String(name || '').toLowerCase();
  if (ANIM_CN[lower]) return ANIM_CN[lower];
  for (const [k, v] of Object.entries(ANIM_CN)) {
    if (lower.includes(k) && k.length >= 3) return v;
  }
  return '';
}

function fmtSize(n) {
  if (!n) return '—';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function fmtTime(t) {
  const d = new Date((t || 0) * 1000);
  if (!t) return '—';
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export class BrowseView {
  constructor({ onOpenTool, onToast }) {
    this.onOpenTool = onOpenTool;
    this.toast = onToast || (() => {});
    this.engine = null;
    this.lib = { mounts: [], files: [] };
    this.results = null;
    this.expanded = new Set(JSON.parse(localStorage.getItem('browse.expanded') || '[]'));
    this.hidden = new Set(JSON.parse(localStorage.getItem('browse.hidden') || '[]'));
    this.view = localStorage.getItem('browse.view') || 'tree';
    this.selected = new Set();
    this.asset = null;
    this.inst = null;
    this.data = null;
    this.anims = [];
    this.animIndex = 0;
    this.playing = true;
    this.loop = true;
    this.speed = 1;
    this.doc = null;
    this.searchTimer = 0;
    this.tab = 'props';
    this.lastClick = null;
    this.pickPath = '';
  }

  async init() {
    this.engine = new Engine($('#brStage'));
    await this.engine.init();
    this.engine.showGrid = true;
    this.engine.mode = 'browse';
    initThumbs(this.engine);
    this.bind();
    await this.loadLibrary();
    this.applyPlayState();
  }

  show() {
    if (this.engine) this.engine.resize();
  }

  // ---------------------------------------------------------- 数据
  async loadLibrary(keepSel = true) {
    try {
      const res = await fetch('/api/browse', { cache: 'no-store' });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '扫描失败');
      this.lib = data;
      if (!keepSel) this.selected.clear();
      const valid = new Set(this.lib.files.map((f) => f.id));
      this.selected = new Set([...this.selected].filter((id) => valid.has(id)));
      $('#brCount').textContent = data.count;
      const mountCount = data.mounts.length;
      $('#brHint').textContent = `${mountCount} 个文件夹 · ${data.count} 个 Spine 资源`;
      this.renderList();
      this.refreshDocBadges();
    } catch (e) {
      $('#brList').innerHTML = `<div class="bs-empty">${esc(e.message)}<br>检查素材文件夹是否还在。</div>`;
      $('#brCount').textContent = '—';
      this.toast(e.message, true);
    }
  }

  async search(q) {
    if (!q.trim()) {
      this.results = null;
      this.renderList();
      return;
    }
    try {
      const res = await fetch('/api/browse/search?q=' + encodeURIComponent(q));
      const data = await res.json();
      this.results = data.files || [];
      this.renderList();
    } catch (e) { /* 忽略 */ }
  }

  refreshDocBadges() {
    const docs = {};
    (this.lib.files || []).forEach((f) => { if (f.doc) docs[f.key] = f.doc; });
    if (this.asset) this.updateDocChip(docs[this.asset.key] || null);
  }

  // ---------------------------------------------------------- 树
  tree() {
    const mounts = (this.lib.mounts || []).map((m) => ({
      id: m.id, name: m.name, path: m.path, main: !!m.main,
      children: new Map(), files: [],
    }));
    const byId = new Map(mounts.map((m) => [m.id, m]));
    const norm = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase();

    for (const f of this.lib.files || []) {
      if (this.hidden.has(f.id)) continue;
      const mount = byId.get(f.mountId) || mounts[0];
      if (!mount) continue;
      const root = norm(mount.path);
      const dir = norm(f.dir);
      let rel = f.dir;
      if (dir.startsWith(root)) rel = f.dir.slice(root.length);
      rel = rel.replace(/^[\\/]+/, '');
      const parts = rel.split(/[\\/]+/).filter(Boolean);
      let node = mount;
      let acc = mount.path;
      for (const part of parts) {
        acc = acc.replace(/[\\/]+$/, '') + '\\' + part;
        if (!node.children.has(part)) {
          node.children.set(part, { name: part, path: acc, children: new Map(), files: [] });
        }
        node = node.children.get(part);
      }
      node.files.push({ ...f, mountPath: mount.path });
    }
    const sortNode = (n) => {
      n.files.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
      for (const c of n.children.values()) sortNode(c);
    };
    mounts.forEach(sortNode);
    return mounts;
  }

  countFiles(node) {
    let n = node.files.length;
    for (const c of node.children.values()) n += this.countFiles(c);
    return n;
  }

  renderList() {
    const list = $('#brList');
    const files = this.results ? this.results.filter((f) => !this.hidden.has(f.id))
      : (this.lib.files || []).filter((f) => !this.hidden.has(f.id));
    if (this.results) {
      list.classList.remove('grid-mode');
      list.innerHTML = `<div class="bs-crumbs" style="padding:6px 8px">搜索结果 · ${files.length} 项</div>`
        + (files.length ? files.map((f) => this.fileRowHTML(f, 0, false)).join('')
          : '<div class="bs-empty">没有匹配的 Spine 资源</div>');
      this.bindThumbs(list, files);
      return;
    }
    if (this.view === 'grid') {
      list.classList.add('grid-mode');
      list.innerHTML = `<div class="br-grid-wrap">${files.map((f) => `
        <button class="br-grid-item ${this.selected.has(f.id) ? 'sel' : ''}" data-file="${esc(f.id)}">
          <span class="br-thumb loading" data-thumb="${esc(f.id)}"></span>
          <b title="${esc(f.name)}">${esc(f.name)}</b>
        </button>`).join('')}</div>`;
      this.bindThumbs(list, files);
      return;
    }
    list.classList.remove('grid-mode');
    const mounts = this.tree();
    const html = [];
    for (const m of mounts) html.push(this.folderHTML(m, 0, true));
    const hiddenCount = this.hidden.size;
    const foot = hiddenCount
      ? `<div class="bs-empty" style="padding:8px;font-size:10px">已隐藏 ${hiddenCount} 项 · <button class="link-btn" data-act="unhide">显示</button></div>`
      : '';
    list.innerHTML = `<div class="br-tree">${html.join('') || '<div class="bs-empty">没有找到 Spine（.atlas + .skel/.json）</div>'}</div>${foot}`;
    this.bindThumbs(list, files);
    this.applySelClasses();
    this.updateBatch();
  }

  folderHTML(node, depth, isMount) {
    const key = isMount ? 'm:' + node.id : node.path;
    const open = this.expanded.has(key);
    const count = this.countFiles(node);
    const kids = [...node.children.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'));
    const pad = 4 + depth * 13;
    let html = `<div class="br-row ${isMount ? 'mount' : ''}" data-folder="${esc(key)}" data-depth="${depth}"
      style="padding-left:${pad}px" title="${esc(node.path || node.name)}">
      <span class="br-twist ${open ? 'open' : ''} ${count ? '' : 'leaf'}">▶</span>
      <span class="br-ico ${isMount ? 'drive' : 'folder'}"></span>
      <span class="br-name">${esc(node.name)}</span>
      <span class="br-sub">${count || ''}</span>
    </div>`;
    if (open) {
      for (const [, child] of kids) html += this.folderHTML(child, depth + 1, false);
      html += node.files.map((f) => this.fileRowHTML(f, depth + 1, false)).join('');
    }
    return html;
  }

  fileRowHTML(f, depth, grid) {
    const pad = 4 + depth * 13;
    const ver = f.version ? `Spine ${esc(f.version)}` : 'Spine';
    const docTag = f.doc ? `<span class="tag doc">已换装 ${f.doc.versionCount || ''}</span>` : '';
    return `<div class="br-row br-file ${this.selected.has(f.id) ? 'sel' : ''}" data-file="${esc(f.id)}"
      style="padding-left:${pad}px" title="${esc(f.id)}">
      <span class="br-thumb loading" data-thumb="${esc(f.id)}"></span>
      <span class="br-file-body">
        <span class="br-file-name">${esc(f.name)}</span>
        <span class="br-file-meta">${ver}${f.pages.length > 1 ? ` · ${f.pages.length}页` : ''}${docTag}</span>
      </span>
      <button class="br-open-tool" data-act="open" data-file="${esc(f.id)}">换装</button>
    </div>`;
  }

  bindThumbs(root, files) {
    const map = new Map(files.map((f) => [f.id, f]));
    $$('[data-thumb]', root).forEach((el) => {
      const f = map.get(el.getAttribute('data-thumb'));
      if (!f) return;
      const cached = thumbSrc(f);
      el.style.backgroundImage = `url("${cached}")`;
      el.classList.add('loading');
      ensureThumb(f, (url) => {
        if (url) {
          el.style.backgroundImage = `url("${url}")`;
          el.classList.remove('loading');
        } else {
          el.classList.remove('loading');
          el.style.backgroundImage = '';
          el.style.background = 'linear-gradient(145deg,#111820,#0a0e12)';
        }
      });
    });
  }

  applySelClasses() {
    $$('#brList [data-file]').forEach((el) => {
      el.classList.toggle('sel', this.selected.has(el.getAttribute('data-file')));
    });
  }

  updateBatch() {
    const bar = $('#brBatch');
    const n = this.selected.size;
    bar.hidden = n < 2;
    if (n >= 2) $('#brBatchCount').textContent = `已选 ${n} 项`;
  }

  // ---------------------------------------------------------- 选择
  fileById(id) {
    return (this.lib.files || []).find((f) => f.id === id)
      || (this.results || []).find((f) => f.id === id);
  }

  async selectFile(id, { batch = false, additive = false, toggle = false } = {}) {
    if (additive) {
      if (toggle && this.selected.has(id)) this.selected.delete(id);
      else this.selected.add(id);
      this.applySelClasses();
      this.updateBatch();
      return;
    }
    this.selected = new Set([id]);
    if (!batch) {
      const f = this.fileById(id);
      if (f) await this.openAsset(f);
    }
    this.applySelClasses();
    this.updateBatch();
  }

  async openAsset(asset) {
    if (!asset) return;
    if (this.asset && this.asset.id === asset.id && this.inst) return;
    this.asset = asset;
    this.doc = null;
    const stage = $('#brStage');
    $('#brEmpty').classList.add('hide');
    $('#brName').textContent = asset.name;
    $('#brMeta').textContent = `${asset.version ? 'Spine ' + asset.version : 'Spine'} · ${asset.pages.length} 页 · ${fmtSize(asset.size)}`;
    $('#brOpenTool').disabled = false;
    $('#brStatus').textContent = '正在载入 ' + asset.name + '…';

    try {
      this.engine.clear();
      this.inst = await this.engine.addInstance(asset, { loop: this.loop });
      this.engine.fit(70, true);
      this.updateZoom();
      this.data = this.inst.data;
      this.anims = this.data.animations || [];
      const cur = this.inst.anim || pickIdle(this.anims) || (this.anims[0] && this.anims[0].name);
      this.animIndex = Math.max(0, this.anims.findIndex((a) => a.name === cur));
      if (cur) this.engine.play(this.inst, cur, this.loop);
      this.engine.playing = this.playing;
      this.fillInspector();
      this.renderAnims();
      this.syncPlaybar();
      $('#brStatus').textContent = `已载入 · ${this.anims.length} 个动画 · ${this.data.bones.length} 根骨骼`;
      this.loadDoc(asset);
    } catch (e) {
      console.error(e);
      $('#brStatus').textContent = '载入失败：' + e.message;
      this.toast('载入失败：' + e.message, true);
      $('#brEmpty').classList.remove('hide');
    }
  }

  async loadDoc(asset) {
    try {
      const res = await fetch('/api/doc/by-key?key=' + encodeURIComponent(asset.key));
      const data = await res.json();
      if (data.ok && data.doc) {
        this.doc = data.doc;
        this.updateDocChip(data.doc);
        this.renderDocPane();
      } else {
        this.doc = null;
        this.updateDocChip(null);
        this.renderDocPane();
      }
    } catch (e) { /* 忽略 */ }
  }

  updateDocChip(doc) {
    const chip = $('#brDocChip');
    const btn = $('#brOpenTool');
    if (doc && doc.versionCount) {
      chip.hidden = false;
      chip.textContent = `换装文件 · ${doc.versionCount} 个成品`;
      btn.textContent = '打开换装文件';
    } else {
      chip.hidden = true;
      btn.textContent = '用换装工具打开';
    }
    if (this.asset && this.asset.doc) this.asset.doc = doc ? { id: doc.id, name: doc.name, versionCount: doc.versionCount } : null;
    if (this.tab === 'doc') this.renderDocPane();
  }

  // ---------------------------------------------------------- 属性
  fillInspector() {
    const a = this.asset, d = this.data;
    if (!a || !d) return;
    $('#brModelCard').innerHTML = `<div class="mc-name">${esc(a.name)}</div>
      <div class="mc-meta">${esc(a.mountName || '')} · ${a.version ? 'Spine ' + esc(a.version) : 'Spine'} · ${a.cat || '未分类'}</div>`;

    const skins = Array.isArray(d.skins) ? d.skins.map((s) => s && s.name).filter(Boolean)
      : Object.keys(d.skins || {});
    const pages = a.pages.length;
    $('#brStats').innerHTML = [
      ['骨骼', d.bones.length], ['槽位', d.slots.length], ['动画', this.anims.length],
      ['皮肤', skins.length], ['图集页', pages],
      ['尺寸', (a.canvas && a.canvas[0]) ? `${a.canvas[0]}×${a.canvas[1]}` : '—'],
    ].map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`).join('');

    const skinBlock = $('#brSkinBlock');
    if (skins.length) {
      skinBlock.hidden = false;
      $('#brSkins').innerHTML = skins.map((s) => `<span class="chip-tag">${esc(s)}</span>`).join('');
    } else skinBlock.hidden = true;

    this.renderDocPane();
  }

  renderDocPane() {
    const wrap = $('#brDocPanel');
    if (!this.asset) {
      wrap.innerHTML = '<div class="empty-note">先选择一个资源</div>';
      return;
    }
    const a = this.asset;
    const doc = this.doc;
    const srcRows = [
      ['资源', a.name], ['文件夹', a.dir], ['图集', a.atlas], ['骨骼', a.skel],
      ['贴图', (a.pages || []).join(', ')],
      ['版本', a.version || '—'], ['大小', fmtSize(a.size)],
    ].map(([k, v]) => `<div class="bkv"><span>${k}</span><b>${esc(v || '—')}</b></div>`).join('');

    let docHTML = '';
    if (doc && doc.versionCount) {
      docHTML = `<div class="doc-mini">
        <b>${esc(doc.name)}</b>
        <span>${doc.versionCount} 个换装成品 · 最近更新 ${fmtTime(doc.updated)}</span>
        <button class="btn primary" data-act="openDoc">打开换装文件</button>
      </div>`;
    } else {
      docHTML = `<div class="doc-mini" style="border-color:#2a333f;background:#0e1217">
        <b style="color:#aeb9c8">还没有换装文件</b>
        <span>用工具生成并保存后，才会出现在文件库里</span>
        <button class="btn primary" data-act="openTool">用换装工具打开</button>
      </div>`;
    }
    wrap.innerHTML = `<div class="block"><div class="block-title">文件</div>${srcRows}</div>
      <div class="block"><div class="block-title">换装文件</div>${docHTML}</div>`;
  }

  // ---------------------------------------------------------- 动画
  renderAnims() {
    const q = ($('#brAnimFilter').value || '').toLowerCase();
    const list = $('#brAnimList');
    const items = this.anims.filter((a) => !q || a.name.toLowerCase().includes(q));
    $('#brAnimCount').textContent = this.anims.length;
    if (!items.length) {
      list.innerHTML = '<div class="empty-note">没有匹配的动画</div>';
      return;
    }
    list.innerHTML = items.map((a) => {
      const idx = this.anims.indexOf(a);
      const cn = cnForAnim(a.name);
      return `<button class="anim-row ${this.anims[this.animIndex] && this.anims[this.animIndex].name === a.name ? 'on' : ''}"
        data-anim="${idx}">
        <span>${esc(a.name)}</span>${cn ? `<span class="an-cn">${cn}</span>` : ''}
        <span class="an-dur">${a.duration ? a.duration.toFixed(2) + 's' : ''}</span>
      </button>`;
    }).join('');
  }

  playAnim(index) {
    if (!this.inst || !this.anims[index]) return;
    this.animIndex = index;
    const name = this.anims[index].name;
    this.engine.play(this.inst, name, this.loop);
    this.engine.playing = this.playing = true;
    this.renderAnims();
    this.syncPlaybar();
    $('#brStatus').textContent = '播放：' + name;
  }

  syncPlaybar() {
    const a = this.anims[this.animIndex];
    const dur = (a && a.duration) || 0;
    $('#timeTotal').textContent = dur.toFixed(2);
    $('#timeNow').textContent = '0.00';
    $('#timeSlider').max = dur || 1;
    $('#timeSlider').value = 0;
    $('#brStAnim').textContent = a ? a.name : '—';
    $('#btnPlay').classList.toggle('paused', !this.playing);
    $('#icoPlay').innerHTML = this.playing
      ? '<path d="M7 5h3v14H7zM14 5h3v14h-3z"/>'
      : '<path d="M7 5l12 7-12 7z"/>';
  }

  applyPlayState() {
    if (this.engine) {
      this.engine.playing = this.playing;
      this.engine.speed = this.speed;
    }
    $('#btnLoop').dataset.on = this.loop ? '1' : '0';
    $('#speed').value = this.speed;
    $('#speedVal').textContent = this.speed.toFixed(2) + '×';
    $('#icoPlay').innerHTML = this.playing
      ? '<path d="M7 5h3v14H7zM14 5h3v14h-3z"/>'
      : '<path d="M7 5l12 7-12 7z"/>';
  }

  // ---------------------------------------------------------- 播放条
  bindPlaybar() {
    $('#btnPlay').onclick = () => {
      this.playing = !this.playing;
      this.applyPlayState();
    };
    $('#btnPrev').onclick = () => this.playAnim((this.animIndex - 1 + this.anims.length) % this.anims.length);
    $('#btnNext').onclick = () => this.playAnim((this.animIndex + 1) % this.anims.length);
    $('#btnLoop').onclick = () => {
      this.loop = !this.loop;
      if (this.inst) this.engine.play(this.inst, this.anims[this.animIndex]?.name, this.loop);
      this.applyPlayState();
    };
    $('#speed').oninput = (e) => {
      this.speed = parseFloat(e.target.value) || 1;
      this.engine.speed = this.speed;
      $('#speedVal').textContent = this.speed.toFixed(2) + '×';
    };
    $('#btnZoomIn').onclick = () => this.engine.zoomAt(1.18);
    $('#btnZoomOut').onclick = () => this.engine.zoomAt(1 / 1.18);
    $('#btnFit').onclick = () => this.engine.fit(70, false);

    $('#timeSlider').oninput = (e) => {
      if (!this.inst) return;
      const t = parseFloat(e.target.value) || 0;
      const track = this.inst.spine.state.tracks[0];
      if (track) {
        track.time = t;
        this.inst.spine.update(0);
      }
      $('#timeNow').textContent = t.toFixed(2);
    };

    this.engine.on('camera', () => this.updateZoom());
    this.engine.on('tick', () => this.updateTime());
  }

  updateZoom() {
    const z = Math.max(0.004, this.engine.cam.z);
    const txt = Math.round(z * 100) + '%';
    $('#zoomVal').textContent = txt;
    $('#brStZoom').textContent = txt;
  }

  updateTime() {
    if (!this.inst) return;
    const track = this.inst.spine.state.tracks[0];
    if (!track) return;
    const t = track.time || 0;
    const dur = (this.anims[this.animIndex] && this.anims[this.animIndex].duration) || 1;
    $('#timeNow').textContent = Math.min(t, dur).toFixed(2);
    if (this.playing) $('#timeSlider').value = Math.min(t, dur);
  }

  // ---------------------------------------------------------- 事件
  bind() {
    const list = $('#brList');
    list.addEventListener('click', (e) => {
      const openBtn = e.target.closest('[data-act="open"]');
      if (openBtn) {
        e.stopPropagation();
        const f = this.fileById(openBtn.dataset.file);
        if (f) this.onOpenTool(f);
        return;
      }
      const unhide = e.target.closest('[data-act="unhide"]');
      if (unhide) {
        this.hidden.clear();
        this.persistHidden();
        this.renderList();
        return;
      }
      const row = e.target.closest('[data-file]');
      if (row) {
        const id = row.dataset.file;
        const additive = e.ctrlKey || e.metaKey;
        const range = e.shiftKey && this.lastClick;
        if (range) {
          const ids = (this.results || this.lib.files).map((f) => f.id);
          const a = ids.indexOf(this.lastClick), b = ids.indexOf(id);
          if (a >= 0 && b >= 0) {
            this.selected = new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1));
            this.applySelClasses();
            this.updateBatch();
            return;
          }
        }
        this.lastClick = id;
        this.selectFile(id, { batch: false, additive, toggle: additive });
        return;
      }
      const folder = e.target.closest('[data-folder]');
      if (folder) {
        const key = folder.dataset.folder;
        if (this.expanded.has(key)) this.expanded.delete(key);
        else this.expanded.add(key);
        localStorage.setItem('browse.expanded', JSON.stringify([...this.expanded]));
        this.renderList();
      }
    });

    list.addEventListener('dblclick', (e) => {
      const row = e.target.closest('[data-file]');
      if (!row) return;
      const f = this.fileById(row.dataset.file);
      if (f) this.onOpenTool(f);
    });

    list.addEventListener('contextmenu', (e) => {
      const fileRow = e.target.closest('[data-file]');
      const folderRow = e.target.closest('[data-folder]');
      if (!fileRow && !folderRow) return;
      e.preventDefault();
      if (fileRow) {
        const f = this.fileById(fileRow.dataset.file);
        if (f) this.showFileMenu(e.clientX, e.clientY, f);
      } else {
        const key = folderRow.dataset.folder;
        const isMount = key.startsWith('m:');
        const mountId = isMount ? key.slice(2) : '';
        this.showFolderMenu(e.clientX, e.clientY, folderRow, mountId);
      }
    });

    $('#brRefresh').onclick = () => this.loadLibrary();
    $('#brAddMount').onclick = () => this.openPicker();
    $('#brFlip').onclick = () => {
      const mounts = this.tree();
      const anyOpen = mounts.some((m) => this.expanded.has('m:' + m.id));
      this.expanded.clear();
      if (!anyOpen) {
        const walk = (node, key) => {
          this.expanded.add(key);
          for (const [name, child] of node.children) walk(child, child.path);
        };
        for (const m of mounts) walk(m, 'm:' + m.id);
      }
      localStorage.setItem('browse.expanded', JSON.stringify([...this.expanded]));
      this.renderList();
    };
    $('#brGrid').onclick = () => {
      this.view = this.view === 'grid' ? 'tree' : 'grid';
      localStorage.setItem('browse.view', this.view);
      $('#brGrid').dataset.on = this.view === 'grid' ? '1' : '0';
      this.renderList();
    };

    $('#brOpenTool').onclick = () => { if (this.asset) this.onOpenTool(this.asset); };

    $('#brShot').onclick = () => {
      if (!this.inst) return this.toast('先选一个资源', true);
      try {
        const cv = this.engine.app.renderer.extract.canvas(this.engine.app.stage);
        const a = document.createElement('a');
        a.href = cv.toDataURL('image/png');
        a.download = (this.asset.name || 'spine') + '.png';
        a.click();
      } catch (e) { this.toast('截图失败：' + e.message, true); }
    };

    // 右侧 tabs
    $$('#brTabs button').forEach((b) => {
      b.onclick = () => {
        this.tab = b.dataset.tab;
        $$('#brTabs button').forEach((x) => x.classList.toggle('active', x === b));
        $$('.bpane').forEach((p) => p.classList.toggle('on', p.dataset.pane === this.tab));
      };
    });

    $('#brAnimFilter').addEventListener('input', () => this.renderAnims());
    $('#brAnimList').addEventListener('click', (e) => {
      const row = e.target.closest('[data-anim]');
      if (row) this.playAnim(parseInt(row.dataset.anim, 10));
    });

    $('#brDocPanel').addEventListener('click', (e) => {
      if (!this.asset) return;
      if (e.target.closest('[data-act="openDoc"]') || e.target.closest('[data-act="openTool"]')) {
        this.onOpenTool(this.asset, { focusDoc: !!this.doc });
      }
    });

    // 搜索
    const search = $('#search');
    search.addEventListener('input', () => {
      clearTimeout(this.searchTimer);
      this.searchTimer = setTimeout(() => this.search(search.value), 220);
    });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { search.value = ''; this.search(''); search.blur(); }
    });

    // 快捷键
    window.addEventListener('keydown', (e) => {
      if (document.querySelector('#app').dataset.view !== 'browse') return;
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.code === 'Space') {
        e.preventDefault();
        this.playing = !this.playing;
        this.applyPlayState();
      } else if (e.key === 'ArrowLeft' && this.anims.length) {
        this.playAnim((this.animIndex - 1 + this.anims.length) % this.anims.length);
      } else if (e.key === 'ArrowRight' && this.anims.length) {
        this.playAnim((this.animIndex + 1) % this.anims.length);
      } else if (e.key.toLowerCase() === 'f') {
        this.engine.fit(70, false);
      }
    });

    // 批量
    $('#brBatch').addEventListener('click', (e) => {
      const b = e.target.closest('[data-batch]');
      if (!b) return;
      const act = b.dataset.batch;
      if (act === 'clear') {
        this.selected.clear();
        this.applySelClasses();
        this.updateBatch();
      } else if (act === 'open') {
        const first = this.fileById([...this.selected][0]);
        if (first) this.onOpenTool(first);
      } else if (act === 'hide') {
        this.selected.forEach((id) => this.hidden.add(id));
        this.selected.clear();
        this.persistHidden();
        this.renderList();
        this.toast('已隐藏，可在列表底部恢复');
      }
    });

    // 文件夹选择器
    $('#pickClose').onclick = $('#pickCancel').onclick = () => { $('#pickModal').hidden = true; };
    $('#pickUp').onclick = () => this.loadPick(this.pickParent || '');
    $('#pickOk').onclick = () => this.addMount(this.pickPath);
    $('#pickList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-pick]');
      if (b) this.loadPick(b.dataset.pick);
    });

    window.addEventListener('resize', () => this.show());
  }

  persistHidden() {
    localStorage.setItem('browse.hidden', JSON.stringify([...this.hidden]));
  }

  showFileMenu(x, y, f) {
    const doc = f.doc;
    const menu = $('#libMenu');
    menu.innerHTML = `
      <button data-m="open">${doc ? '打开换装文件' : '用换装工具打开'}</button>
      <button data-m="folder">在资源管理器打开</button>
      <button data-m="copy">复制路径</button>
      <div class="sep"></div>
      <button data-m="hide">从列表隐藏</button>`;
    this.positionMenu(menu, x, y);
    menu.onclick = (e) => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      menu.hidden = true;
      if (b.dataset.m === 'open') this.onOpenTool(f);
      if (b.dataset.m === 'folder') this.reveal(f.dir);
      if (b.dataset.m === 'copy') navigator.clipboard.writeText(f.id).then(() => this.toast('路径已复制'));
      if (b.dataset.m === 'hide') { this.hidden.add(f.id); this.persistHidden(); this.renderList(); }
    };
  }

  showFolderMenu(x, y, row, mountId) {
    const menu = $('#libMenu');
    const key = row.dataset.folder;
    menu.innerHTML = `
      <button data-m="add">添加文件夹…</button>
      <button data-m="refresh">重新扫描</button>
      <button data-m="copy">复制路径</button>
      ${mountId ? '<div class="sep"></div><button data-m="remove" class="danger">从资源库移除</button>' : ''}`;
    this.positionMenu(menu, x, y);
    const path = row.title || '';
    menu.onclick = async (e) => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      menu.hidden = true;
      if (b.dataset.m === 'add') this.openPicker();
      if (b.dataset.m === 'refresh') this.loadLibrary();
      if (b.dataset.m === 'copy') navigator.clipboard.writeText(path).then(() => this.toast('路径已复制'));
      if (b.dataset.m === 'remove' && mountId) {
        const res = await fetch('/api/mounts/remove', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: mountId }),
        });
        const data = await res.json();
        if (data.ok) { this.toast('已移除挂载'); this.loadLibrary(); }
        else this.toast(data.error || '移除失败', true);
      }
    };
  }

  positionMenu(menu, x, y) {
    menu.hidden = false;
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = Math.min(x, window.innerWidth - w - 8) + 'px';
    menu.style.top = Math.min(y, window.innerHeight - h - 8) + 'px';
  }

  reveal(p) {
    fetch('/api/reveal', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: p }),
    }).then((r) => r.json()).then((d) => { if (!d.ok) this.toast(d.error || '打开失败', true); });
  }

  // ---------------------------------------------------------- 添加文件夹
  openPicker() {
    this.pickParent = '';
    $('#pickModal').hidden = false;
    this.loadPick('');
  }

  async loadPick(path) {
    try {
      const res = await fetch('/api/browse/pick?path=' + encodeURIComponent(path));
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '读取失败');
      this.pickPath = data.path;
      this.pickParent = data.parent;
      $('#pickPath').textContent = data.path || '选择磁盘';
      $('#pickList').innerHTML = (data.dirs || []).map((d) => `
        <button class="pick-item" data-pick="${esc(d.path)}">
          <span class="br-ico ${d.type === 'drive' ? 'drive' : 'folder'}"></span>
          <span>${esc(d.name)}</span>
          <span class="pick-go">进入 ›</span>
        </button>`).join('') || '<div class="bs-empty">这个文件夹下没有子文件夹，可以直接选它</div>';
      $('#pickUp').disabled = !data.parent;
    } catch (e) { this.toast(e.message, true); }
  }

  async addMount(path) {
    if (!path) return;
    try {
      const res = await fetch('/api/mounts/add', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '添加失败');
      $('#pickModal').hidden = true;
      this.toast('已加入资源库，正在扫描…');
      await this.loadLibrary();
      if (this.onMountsChanged) this.onMountsChanged(data.mounts);
    } catch (e) { this.toast(e.message, true); }
  }

  // ---------------------------------------------------------- 外部
  async openToolForAsset(key) {
    return this.onOpenTool(this.asset || this.fileById(key));
  }
}
