/* ============================================================
   engine.js —— 舞台引擎：相机 / 资源加载 / 场景对象 / 选中框
   ============================================================ */

const PXC = () => window.PIXI.spine.core;  // spine-core 命名空间

export const fileUrl = (p) => '/api/file?p=' + encodeURIComponent(p);
export const thumbUrl = (key) => '/api/thumb?id=' + encodeURIComponent(key);

const IDLE_HINTS = ['idle', 'stand', 'std', 'zhan_loop', 'zhanli_loop', 'loop', 'wait', 'dai'];

const clampNum = (v, lo, hi, dflt) => {
  const n = Number(v);
  if (!isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
};

/* ============================================================
   区域几何：贝塞尔多边形（照搬参考站的节点模型）
   node = { x, y, cp1x, cp1y, cp2x, cp2y }
   ============================================================ */
export const mkNode = (x, y) => ({
  x: Math.round(x), y: Math.round(y),
  cp1x: Math.round(x), cp1y: Math.round(y),
  cp2x: Math.round(x), cp2y: Math.round(y),
});

/** 圆形/椭圆 → 8 个贝塞尔节点 */
export function circleNodes(cx, cy, rx, ry) {
  const num = 8, out = [];
  for (let i = 0; i < num; i++) {
    const a = (i / num) * Math.PI * 2;
    const x = cx + Math.cos(a) * rx;
    const y = cy + Math.sin(a) * ry;
    const t = 0.26;
    const tx = -Math.sin(a) * rx * t;
    const ty = Math.cos(a) * ry * t;
    out.push({
      x: Math.round(x), y: Math.round(y),
      cp1x: Math.round(x - tx), cp1y: Math.round(y - ty),
      cp2x: Math.round(x + tx), cp2y: Math.round(y + ty),
    });
  }
  return out;
}

/** 三次贝塞尔采样成多边形点列（碰撞、命中都用它） */
export function sampleNodes(nodes, closed = true) {
  if (!nodes || !nodes.length) return [];
  if (nodes.length < 3) return nodes.map((n) => [n.x, n.y]);
  const pts = [];
  const count = closed ? nodes.length : nodes.length - 1;
  const STEPS = 12;
  for (let i = 0; i < count; i++) {
    const a = nodes[i], b = nodes[(i + 1) % nodes.length];
    for (let s = 0; s < STEPS; s++) {
      const t = s / STEPS, mt = 1 - t;
      pts.push([
        mt * mt * mt * a.x + 3 * mt * mt * t * a.cp2x + 3 * mt * t * t * b.cp1x + t * t * t * b.x,
        mt * mt * mt * a.y + 3 * mt * mt * t * a.cp2y + 3 * mt * t * t * b.cp1y + t * t * t * b.y,
      ]);
    }
  }
  if (!closed) { const l = nodes[nodes.length - 1]; pts.push([l.x, l.y]); }
  return pts;
}

export function pointInPoly(x, y, poly) {
  if (!poly || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const hit = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-9) + xi);
    if (hit) inside = !inside;
  }
  return inside;
}

/** 找最近的贝塞尔边（点击边线加点用） */
/** 找到离点最近的贝塞尔边：返回 {i, t, x, y, d}（t 用于无损拆分曲线） */
export function nearestEdgePoint(nodes, px, py, closed = true, threshold = 10) {
  if (!nodes || nodes.length < 2) return null;
  const count = closed ? nodes.length : nodes.length - 1;
  let best = null;
  for (let i = 0; i < count; i++) {
    const a = nodes[i], b = nodes[(i + 1) % nodes.length];
    const STEPS = 24;
    for (let k = 0; k <= STEPS; k++) {
      const t = k / STEPS, mt = 1 - t;
      const x = mt * mt * mt * a.x + 3 * mt * mt * t * a.cp2x + 3 * mt * t * t * b.cp1x + t * t * t * b.x;
      const y = mt * mt * mt * a.y + 3 * mt * mt * t * a.cp2y + 3 * mt * t * t * b.cp1y + t * t * t * b.y;
      const d = Math.hypot(px - x, py - y);
      if (!best || d < best.d) best = { i, t, x, y, d };
    }
  }
  if (!best || best.d > threshold) return null;
  return best;
}

export function closestSegment(nodes, px, py, closed = true, threshold = 9) {
  if (!nodes || nodes.length < 2) return -1;
  const count = closed ? nodes.length : nodes.length - 1;
  let best = -1, bestD = threshold;
  for (let i = 0; i < count; i++) {
    const a = nodes[i], b = nodes[(i + 1) % nodes.length];
    const steps = 16;
    for (let s = 1; s < steps; s++) {
      const t = s / steps, mt = 1 - t;
      const sx = mt * mt * mt * a.x + 3 * mt * mt * t * a.cp2x + 3 * mt * t * t * b.cp1x + t * t * t * b.x;
      const sy = mt * mt * mt * a.y + 3 * mt * mt * t * a.cp2y + 3 * mt * t * t * b.cp1y + t * t * t * b.y;
      const d = Math.hypot(px - sx, py - sy);
      if (d < bestD) { bestD = d; best = i; }
    }
  }
  return best;
}

/* ---------- 资源加载（带缓存） ---------- */
const dataCache = new Map();      // assetId -> Promise<skeletonData>
const atlasCache = new Map();     // assetId -> Promise<atlas>
const infoCache = new Map();      // assetId -> {animations:[{name,duration}], skins:[], ...}

export function assetInfo(asset) {
  return infoCache.get(asset.id) || null;
}

async function loadAtlas(asset) {
  if (atlasCache.has(asset.id)) return atlasCache.get(asset.id);
  const p = (async () => {
    const res = await fetch(fileUrl(asset.atlas));
    if (!res.ok) throw new Error('图集读取失败: ' + asset.atlas);
    const text = await res.text();
    const sep = Math.max(asset.atlas.lastIndexOf('/'), asset.atlas.lastIndexOf('\\'));
    const dir = asset.atlas.slice(0, sep + 1);
    const atlas = await new Promise((resolve, reject) => {
      try {
        // 注意：构造签名是 (text, textureLoader, callback)，解析是异步的
        new (PXC().TextureAtlas)(
          text,
          (line, cb) => cb(PIXI.BaseTexture.from(fileUrl(dir + line))),
          (a) => (a ? resolve(a) : reject(new Error('图集页图片加载失败')) )
        );
      } catch (e) { reject(e); }
    });
    // 关键：BaseTexture 是异步解码的，没等它加载完就渲染会得到纯黑剪影
    // （pages 里会混入 null 占位，先过滤掉）
    const pages = (atlas.pages || []).filter((p) => p && p.baseTexture);
    await Promise.all(pages.map((page) => new Promise((res) => {
      const bt = page.baseTexture;
      if (bt.valid) return res();
      let done = false;
      const finish = () => { if (!done) { done = true; res(); } };
      bt.once('loaded', finish);
      bt.once('error', finish);
      setTimeout(finish, 5000);
    })));
    return atlas;
  })();
  atlasCache.set(asset.id, p);
  p.catch(() => atlasCache.delete(asset.id));
  return p;
}

/**
 * 3.5 / 3.6 版的 JSON 把 skins 写成 {default: {槽位: {附件: {...}}}}，
 * 而 3.8 运行时只认数组 [{name, attachments}]，直接读会得到“0 个皮肤 + 空画布”。
 * 这里做一次就地升级，顺便把 3.6 之前的加权网格类型名换掉。
 */
function upgradeLegacyJson(json) {
  if (!json) return json;
  if (!Array.isArray(json.skins)) {
    if (json.skins && typeof json.skins === 'object') {
      const arr = [];
      for (const name of Object.keys(json.skins)) {
        arr.push({ name, attachments: json.skins[name] || {} });
      }
      json.skins = arr;
    } else {
      json.skins = [];
    }
  }
  // 3.5~3.8 的贝塞尔曲线是数组 [c1,c2,c3,c4]，运行时只认 curve + c2/c3/c4 四个字段
  const fixCurves = (node) => {
    if (Array.isArray(node)) { node.forEach(fixCurves); return; }
    if (!node || typeof node !== 'object') return;
    const c = node.curve;
    if (Array.isArray(c) && c.length >= 4) {
      node.curve = c[0]; node.c2 = c[1]; node.c3 = c[2]; node.c4 = c[3];
    } else if (Array.isArray(c) && c.length === 1) {
      node.curve = c[0];
    }
    for (const k in node) fixCurves(node[k]);
  };
  fixCurves(json.animations || {});

  const typeMap = { weightedmesh: 'skinnedmesh', weightedlinkedmesh: 'linkedmesh' };
  for (const skin of json.skins) {
    const atts = skin.attachments || {};
    for (const slot in atts) {
      const map = atts[slot];
      if (!map) continue;
      for (const key in map) {
        const a = map[key];
        if (a && a.type && typeMap[a.type]) a.type = typeMap[a.type];
      }
    }
  }
  return json;
}

export async function loadSkeleton(asset) {
  if (dataCache.has(asset.id)) return dataCache.get(asset.id);
  const p = (async () => {
    const atlas = await loadAtlas(asset);
    const res = await fetch(fileUrl(asset.skel));
    if (!res.ok) throw new Error('骨架读取失败: ' + asset.skel);
    let data;
    if (/\.json$/i.test(asset.skel)) {
      const raw = await res.json();
      const defSkinName = raw && raw.skeleton && raw.skeleton.default;
      const json = upgradeLegacyJson(raw);
      data = new (PXC().SkeletonJson)(new (PXC().AtlasAttachmentLoader)(atlas)).readSkeletonData(json);
      if (defSkinName) data.defaultSkin = data.findSkin(defSkinName) || data.defaultSkin;
    } else {
      const buf = await res.arrayBuffer();
      data = new (PXC().SkeletonBinary)(new (PXC().AtlasAttachmentLoader)(atlas)).readSkeletonData(new Uint8Array(buf));
    }
    // 3.8 的 JSON/Binary 允许默认皮肤不叫 "default"（例如 "Cyan"）；
    // 这个运行时只在皮肤名为 "default" 时才自动设为默认，否则所有槽位都取不到附件、画布全空。
    if (!data.defaultSkin && data.skins && data.skins.length) data.defaultSkin = data.skins[0];
    infoCache.set(asset.id, {
      animations: (data.animations || []).map((a) => ({ name: a.name, duration: a.duration })),
      skins: (data.skins || []).filter(Boolean).map((s) => s.name),
      bones: (data.bones || []).length,
      slots: (data.slots || []).length,
      events: (data.events || []).length,
      version: data.version || asset.version || '',
      width: data.width,
      height: data.height,
    });
    return data;
  })();
  dataCache.set(asset.id, p);
  p.catch(() => dataCache.delete(asset.id));
  return p;
}

export function pickIdle(animations) {
  if (!animations.length) return null;
  const names = animations.map((a) => a.name);
  for (const hint of IDLE_HINTS) {
    const hit = names.find((n) => n.toLowerCase().includes(hint) && /loop|idle|stand|dai/.test(n.toLowerCase()));
    if (hit) return hit;
  }
  for (const hint of IDLE_HINTS) {
    const hit = names.find((n) => n.toLowerCase().includes(hint));
    if (hit) return hit;
  }
  // 兜底：优先挑不像攻击/受击/移动的动作
  const bad = /atk|attack|hit|hurt|die|death|skill|cast|run|walk|move|jump|dash|spell/i;
  return names.find((n) => !bad.test(n)) || names[0];
}

export function defaultScaleFor(cat, boundsH) {
  const target = cat === '角色' ? 500 : cat === '特效' ? 340 : cat === '物品' ? 200 : 320;
  if (!boundsH || !isFinite(boundsH) || boundsH <= 0) return 1;
  return Math.min(6, Math.max(0.02, target / boundsH));
}

/* ---------- 引擎 ---------- */
export class Engine {
  constructor(mount) {
    this.mount = mount;
    this.app = null;
    this.world = null;
    this.grid = null;
    this.bg = null;
    this.instances = [];
    this.selectedId = null;
    this.hoverId = null;
    this.activeCharId = null;                // 唯一受控角色：WASD 只作用于它
    this.cam = { x: 0, y: 0, z: 1, tx: 0, ty: 0, tz: 1 };
    this.showGrid = true;
    this.playing = true;
    this.speed = 1;
    this.mode = 'browse';
    this.runMode = false;
    this.env = { bgColor: 0x0b0f15 };
    this._seq = 0;
    this._listeners = { select: [], camera: [], objects: [], tick: [], zones: [] };
    this._drag = null;
    this._gizmo = null;
    this._timeMonitor = 0;

    /* ── 场景编排：区域 / 输入 / 摄像机 ───────────── */
    this.zones = [];                       // {id,type,name,visible,locked,opacity,nodes[]}
    this.tool = 'select';                  // select | walk | block
    this.zoneSub = 'select';               // select | node | draw_points | draw_rect | draw_circle
    this.cursorOverride = null;            // 放置类工具统一光标（由 app 设置）
    this.zoneSel = null;                   // 选中的区域 id
    this.selectedNode = -1;                // 选中的节点索引
    this.zoneDraft = null;                 // 逐点绘制中的节点
    this.zoneShape = null;                 // 矩形/圆形拖拽中
    this.edgeHover = null;                 // 鼠标靠近区域边线：{zoneId,i,t,x,y}
    this.showCamFrame = false;             // 显示「游玩视角」预览框
    this.spaceDown = false;                // 空格按住 = 临时平移
    this._pointer = { x: 0, y: 0 };
    this.mouseWorld = null;                // 鼠标世界坐标（橡皮筋用）
    this._polyCache = null;
    this.undoStack = [];
    this.redoStack = [];
    this.layerVisible = { walk: true, block: true };
    this.keys = new Set();                 // 运行时按住的键（支持 WASD 组合）
    this.moveVec = { x: 0, y: 0 };         // 移动端摇杆的模拟量（-1..1），与 keys 等价
    this.follow = {
      on: true, zoom: 1.35, smooth: 0.12,
      offsetX: 0, offsetY: -60, deadX: 90, deadY: 70, clamp: true,
    };
    this._editCam = null;                  // 进入运行时前的编辑视角
    this._zoneSeq = 0;
  }

  on(evt, fn) { (this._listeners[evt] || (this._listeners[evt] = [])).push(fn); return this; }
  emit(evt, ...args) { (this._listeners[evt] || []).forEach((f) => f(...args)); }

  async init() {
    const app = new PIXI.Application({
      resizeTo: this.mount,
      antialias: true,
      backgroundColor: this.env.bgColor,
      backgroundAlpha: 1,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      powerPreference: 'high-performance',
    });
    this.app = app;
    this.mount.appendChild(app.view);
    app.view.style.touchAction = 'none';

    this.world = new PIXI.Container();
    this.grid = new PIXI.Graphics();
    this.bgLayer = new PIXI.Container();
    this.zoneLayer = new PIXI.Container();
    this.objLayer = new PIXI.Container();
    this.objLayer.sortableChildren = true;
    this.world.addChild(this.grid, this.bgLayer, this.zoneLayer, this.objLayer);
    app.stage.addChild(this.world);
    app.stage.sortableChildren = true;

    this.overlay = new PIXI.Container();
    app.stage.addChild(this.overlay);
    this.gizmoGfx = new PIXI.Graphics();
    this.zoneGfx = new PIXI.Graphics();
    this.drawGfx = new PIXI.Graphics();
    this.overlay.addChild(this.zoneGfx, this.gizmoGfx, this.drawGfx);

    app.renderer.on('resize', () => this.drawGrid());
    app.ticker.add(() => this.tick());

    this.bindInput();
    this.applyCamera();
    this.drawGrid();
  }

  /* ---------- 相机 ---------- */
  get viewW() { return this.app.renderer.width / this.app.renderer.resolution; }
  get viewH() { return this.app.renderer.height / this.app.renderer.resolution; }

  applyCamera() {
    const { x, y, z } = this.cam;
    this.world.scale.set(z);
    this.world.position.set(this.viewW / 2 - x * z, this.viewH / 2 - y * z);
    this.drawGrid();
    this.drawZones();
  }

  screenToWorld(sx, sy) {
    const { x, y, z } = this.cam;
    return { x: x + (sx - this.viewW / 2) / z, y: y + (sy - this.viewH / 2) / z };
  }
  worldToScreen(wx, wy) {
    const { x, y, z } = this.cam;
    return { x: (wx - x) * z + this.viewW / 2, y: (wy - y) * z + this.viewH / 2 };
  }

  setCamera(cx, cy, cz, instant) {
    this.cam.tx = cx; this.cam.ty = cy; this.cam.tz = Math.min(24, Math.max(0.004, cz));
    if (instant) { this.cam.x = cx; this.cam.y = cy; this.cam.z = this.cam.tz; this.applyCamera(); this.emit('camera', this.cam); }
  }

  zoomAt(factor, sx, sy) {
    const before = this.screenToWorld(sx, sy);
    const z = Math.min(24, Math.max(0.004, this.cam.tz * factor));
    // 保持鼠标下的世界点不动
    this.cam.tz = z;
    const nx = before.x - (sx - this.viewW / 2) / z;
    const ny = before.y - (sy - this.viewH / 2) / z;
    this.cam.tx = nx; this.cam.ty = ny;
    // 直接应用，保证跟手；缓动只用于 fit 之类的跳转
    this.cam.x = nx; this.cam.y = ny; this.cam.z = z;
    this.applyCamera();
    this.emit('camera', this.cam);
  }

  setZoom(z, sx = this.viewW / 2, sy = this.viewH / 2) {
    this.zoomAt(z / this.cam.z, sx, sy);
  }

  /* ---------- 网格 ---------- */
  drawGrid() {
    const g = this.grid;
    if (!g) return;
    g.clear();
    // 运行时是成品画面，不显示参考网格
    if (!this.showGrid || this.runMode) { g.visible = false; return; }
    g.visible = true;
    const z = this.cam.z;
    let step = 64;
    while (step * z < 44) step *= 2;
    while (step * z > 180) step /= 2;
    const tl = this.screenToWorld(0, 0);
    const br = this.screenToWorld(this.viewW, this.viewH);
    const x0 = Math.floor(tl.x / step) * step;
    const y0 = Math.floor(tl.y / step) * step;
    const alpha = Math.min(0.10, Math.max(0.03, 0.05 * Math.min(1, z * 2)));
    // 细线
    for (let x = x0; x <= br.x; x += step) {
      g.lineStyle(1 / z, 0xffffff, alpha);
      g.moveTo(x, tl.y); g.lineTo(x, br.y);
    }
    for (let y = y0; y <= br.y; y += step) {
      g.lineStyle(1 / z, 0xffffff, alpha);
      g.moveTo(tl.x, y); g.lineTo(br.x, y);
    }
    // 主轴线
    g.lineStyle(1.4 / z, 0x6f8fd0, 0.22);
    g.moveTo(tl.x, 0); g.lineTo(br.x, 0);
    g.moveTo(0, tl.y); g.lineTo(0, br.y);
  }

  /* ---------- 对象 ---------- */
  get selected() { return this.instances.find((i) => i.id === this.selectedId) || null; }
  get(id) { return this.instances.find((i) => i.id === id) || null; }

  async addInstance(asset, opts = {}) {
    const data = await loadSkeleton(asset);
    if (!data.animations || !data.animations.length) {
      throw new Error('这个 Spine 没有任何动画（静态骨架），画布不显示');
    }
    const spine = new PIXI.spine.Spine(data);
    spine.autoUpdate = false;
    spine.state.data.defaultMix = opts.mix != null ? opts.mix : 0.12;

    // 默认皮肤不一定叫 default：构造后显式套上，否则槽位全部无附件（空画布）
    const defSkin = data.defaultSkin || (data.skins && data.skins[0]);
    if (defSkin && !opts.skin) {
      spine.skeleton.setSkin(defSkin);
      spine.skeleton.setToSetupPose();
    }

    // 初始姿态 → 量出尺寸，便于自动缩放
    const idle = pickIdle(data.animations || []);
    if (idle) {
      const e = spine.state.setAnimation(0, idle, true);
    }
    spine.update(0.001);
    const lb = spine.getLocalBounds();
    const h = lb.height || data.height || 1;

    const inst = {
      id: 'o' + ++this._seq,
      assetId: asset.id,
      name: asset.name,
      cat: asset.cat || '',
      spine, data,
      x: opts.x != null ? opts.x : 0,
      y: opts.y != null ? opts.y : 0,
      scale: opts.scale != null ? opts.scale : defaultScaleFor(asset.cat, h),
      rot: opts.rot || 0,
      flip: !!opts.flip,
      baseFlip: !!opts.baseFlip,          // 素材原画是否朝左
      speed: opts.speed != null ? opts.speed : 260,   // 移动速度 px/s
      vScale: opts.vScale != null ? opts.vScale : 0.86, // 纵向移动倍率（透视感）
      alpha: opts.alpha != null ? opts.alpha : 1,
      anim: opts.anim || (idle || null),
      skin: opts.skin || null,
      loop: opts.loop !== false,
      control: opts.control !== undefined ? opts.control : (!this.activeCharId && asset.cat !== '特效' && asset.cat !== '物品'),
      bindings: opts.bindings ? { ...opts.bindings } : {},
      oneShot: !!opts.oneShot,       // 特效：触发即播、播完隐藏
      hidden: !!opts.hidden,
      asset,
    };

    // 移动/待机动画：没显式指定就按命名自动猜一个
    const names = (data.animations || []).map((a) => a.name);
    const autoMove = names.find((n) => /walk/i.test(n) && !/start|end|to_|stop|back|turn/i.test(n))
      || names.find((n) => /\b(run|move)\b/i.test(n))
      || names.find((n) => /walk|run|move|zou|pao/i.test(n))
      || null;
    // 存档里可能是 null（老场景没配），当作“自动识别”处理
    inst.moveAnim = opts.moveAnim || autoMove;
    inst.idleAnim = opts.idleAnim || idle || null;
    inst.moving = false;
    if (inst.control && !this.activeCharId) this.activeCharId = inst.id;
    this.objLayer.addChild(spine);
    this.instances.push(inst);
    this.applyTransform(inst);

    if (inst.anim) {
      const e = spine.state.setAnimation(0, inst.anim, inst.loop);
      if (inst.oneShot) { inst.hidden = true; spine.visible = false; }
    }
    if (inst.skin) this.setSkin(inst, inst.skin, true);
    if (inst.hidden) spine.visible = false;
    // 先算一帧世界矩阵，fit()/选中框/缩略图才能拿到真实 bounds
    spine.update(0.001);

    // 一次性特效播完自动隐藏；普通动作播完回到待机
    spine.state.addListener({
      complete: (entry) => {
        const an = entry.animation && entry.animation.name;
        if (inst.oneShot && an === inst.anim) {
          inst.hidden = true; spine.visible = false;
          this.emit('objects');
          return;
        }
        // 按住按键的动作：这一遍播完 → 立刻重播，按住就一直循环
        if (inst.holdAnim && an === inst.holdAnim) {
          if (inst.holdDown) {
            spine.state.setAnimation(0, inst.holdAnim, false);
            return;
          }
          // 已经松手：这一遍播完再回到「走路 / 待机」
          inst.holdAnim = null;
          inst.hold = null;
          inst.autoReturn = false;
          inst.act = null;
          const back = (inst.moving && inst.moveAnim)
            ? inst.moveAnim
            : (inst.returnAnim || pickIdle(inst.data.animations || []));
          if (back) {
            const e2 = spine.state.setAnimation(0, back, true);
            if (e2) e2.mixDuration = 0.08;
            inst.anim = back; inst.loop = true;
          }
          return;
        }
        if (inst.autoReturn && inst.returnAnim && entry.animation) {
          if (entry.animation.name !== inst.returnAnim) {
            inst.spine.state.setAnimation(0, inst.returnAnim, true);
            inst.anim = inst.returnAnim;
            inst.loop = true;
          }
          inst.act = null;
        }
      },
    });

    this.emit('objects', this.instances);
    return inst;
  }

  removeInstance(id) {
    const idx = this.instances.findIndex((i) => i.id === id);
    if (idx < 0) return;
    const inst = this.instances[idx];
    this.objLayer.removeChild(inst.spine);
    inst.spine.destroy({ children: true, texture: false, baseTexture: false });
    this.instances.splice(idx, 1);
    if (this.selectedId === id) this.select(null);
    this.emit('objects', this.instances);
  }

  clear() {
    [...this.instances].forEach((i) => this.removeInstance(i.id));
    this.setBackground(null);
    this.select(null);
    this.emit('objects', this.instances);
  }

  select(id) {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.emit('select', this.selected);
  }

  applyTransform(inst) {
    const sp = inst.spine;
    sp.position.set(inst.x, inst.y);
    sp.scale.set(inst.scale * (inst.flip ? -1 : 1), inst.scale);
    sp.rotation = (inst.rot * Math.PI) / 180;
    sp.alpha = inst.alpha;
    sp.visible = !inst.hidden;
    sp.zIndex = this.instances.indexOf(inst);
    // 缩放变了，脚底偏移要重新量
    if (inst._footScale !== inst.scale) { inst._footScale = inst.scale; inst.footOffY = null; }
  }

  setTransform(inst, patch) {
    Object.assign(inst, patch);
    this.applyTransform(inst);
  }

  setSkin(inst, skinName, silent) {
    const ok = inst.spine.skeleton.setSkinByName(skinName || 'default');
    inst.spine.skeleton.setSlotsToSetupPose();
    inst.skin = skinName;
    if (inst.anim) inst.spine.state.setAnimation(0, inst.anim, inst.loop);
    if (!silent) this.emit('select', inst);
  }

  play(inst, animName, loop) {
    const spine = inst.spine;
    if (inst.oneShot) { inst.hidden = false; spine.visible = true; }
    if (!animName) return;
    // 正在播「不可打断」的动作：其它动作请求一律忽略
    if (inst.act && inst.act.noCancel && inst.act.anim !== animName) return;
    // 被别的动作顶掉 → 动作锁同时失效，避免残留
    if (inst.act && inst.act.anim !== animName) inst.act = null;
    const e = spine.state.setAnimation(0, animName, loop != null ? loop : inst.loop);
    inst.anim = animName;
    if (loop != null) inst.loop = loop;
    this.emit('select', inst);
  }

  trigger(inst) {
    if (!inst) return;
    inst.hidden = false;
    inst.spine.visible = true;
    inst.spine.state.setAnimation(0, inst.anim || pickIdle(inst.data.animations || []), false);
    inst.spine.state.addEmptyAnimation(0, 0.15, 0);
  }

  /* ==========================================================
     可行走区 / 阻挡区（贝塞尔节点多边形，功能对齐参考站）
     ========================================================== */
  /** 旧存档迁移：rect/ellipse 的 x/y/w/h → 节点数组 */
  _normZone(z) {
    const type = z.type === 'block' ? 'block' : 'walk';
    let nodes = null;
    if (Array.isArray(z.nodes) && z.nodes.length >= 3) {
      nodes = z.nodes.map((n) => ({
        x: +n.x || 0, y: +n.y || 0,
        cp1x: n.cp1x != null ? +n.cp1x : (+n.x || 0),
        cp1y: n.cp1y != null ? +n.cp1y : (+n.y || 0),
        cp2x: n.cp2x != null ? +n.cp2x : (+n.x || 0),
        cp2y: n.cp2y != null ? +n.cp2y : (+n.y || 0),
      }));
    } else {
      const x0 = Math.min(+z.x || 0, (+z.x || 0) + (+z.w || 0));
      const y0 = Math.min(+z.y || 0, (+z.y || 0) + (+z.h || 0));
      const w = Math.max(1, Math.abs(+z.w || 1));
      const h = Math.max(1, Math.abs(+z.h || 1));
      nodes = z.shape === 'ellipse'
        ? circleNodes(x0 + w / 2, y0 + h / 2, w / 2, h / 2)
        : [mkNode(x0, y0), mkNode(x0 + w, y0), mkNode(x0 + w, y0 + h), mkNode(x0, y0 + h)];
    }
    return {
      id: z.id || 'z' + ++this._zoneSeq,
      type,
      name: z.name || (type === 'walk' ? '可行走区' : '阻挡区'),
      visible: z.visible !== false,
      locked: !!z.locked,
      opacity: z.opacity != null ? clampNum(z.opacity, 5, 100, 100) : 100,
      nodes,
    };
  }

  setZones(list) {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.zones = (list || []).map((z) => this._normZone(z));
    this.zones.forEach((z) => { if (/^z(\d+)$/.test(z.id)) this._zoneSeq = Math.max(this._zoneSeq, +z.id.slice(1)); });
    this.zoneSel = null;
    this.selectedNode = -1;
    this.zoneDraft = null;
    this.invalidateZones();
    this.drawZones();
    this.emit('zones', this.zones);
  }

  /** 新建区域：传 nodes，或传 x/y/w/h(+shape) */
  addZone(opts) {
    this.pushZoneUndo('新建区域');
    let nodes = opts.nodes;
    if (!Array.isArray(nodes) || nodes.length < 3) {
      const x0 = Math.min(opts.x, opts.x + opts.w), y0 = Math.min(opts.y, opts.y + opts.h);
      const w = Math.max(1, Math.abs(opts.w)), h = Math.max(1, Math.abs(opts.h));
      nodes = opts.shape === 'ellipse'
        ? circleNodes(x0 + w / 2, y0 + h / 2, w / 2, h / 2)
        : [mkNode(x0, y0), mkNode(x0 + w, y0), mkNode(x0 + w, y0 + h), mkNode(x0, y0 + h)];
    }
    const type = opts.type === 'block' ? 'block' : 'walk';
    const n = this.zones.filter((z) => z.type === type).length + 1;
    const z = {
      id: 'z' + ++this._zoneSeq,
      type,
      name: (type === 'walk' ? '可行走区' : '阻挡区') + ' #' + n,
      visible: true,
      locked: false,
      opacity: opts.opacity != null ? opts.opacity : 100,
      nodes,
    };
    this.zones.push(z);
    this.zoneSel = z.id;
    this.selectedNode = -1;
    this.invalidateZones();
    this.drawZones();
    this.emit('zones', this.zones);
    return z;
  }

  removeZone(id) {
    const i = this.zones.findIndex((z) => z.id === id);
    if (i < 0) return;
    this.pushZoneUndo('删除区域');
    this.zones.splice(i, 1);
    if (this.zoneSel === id) { this.zoneSel = null; this.selectedNode = -1; }
    this.invalidateZones();
    this.drawZones();
    this.emit('zones', this.zones);
  }

  clearZones() {
    this.pushZoneUndo('清空区域');
    this.zones = [];
    this.zoneSel = null;
    this.selectedNode = -1;
    this.zoneDraft = null;
    this.invalidateZones();
    this.drawZones();
    this.emit('zones', this.zones);
  }

  getZone(id) { return this.zones.find((z) => z.id === id) || null; }

  /** 区域几何变了 → 采样缓存失效 */
  invalidateZones() { this._polyCache = null; }

  /* ---------- 区域撤销 / 重做 ---------- */
  pushZoneUndo(label) {
    this.undoStack.push({ label: label || '编辑区域', json: JSON.stringify(this.zones) });
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  _recordZoneUndo(json, label) {
    this.undoStack.push({ label, json });
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  _loadZoneSnapshot(json) {
    this.zones = (JSON.parse(json) || []).map((z) => this._normZone(z));
    this.zoneSel = null;
    this.selectedNode = -1;
    this.zoneDraft = null;
    this.invalidateZones();
    this.drawZones();
    this.emit('zones', this.zones);
  }

  undoZone() {
    const s = this.undoStack.pop();
    if (!s) { this.emit('zoneMsg', '没有可撤销的操作'); return false; }
    this.redoStack.push({ label: s.label, json: JSON.stringify(this.zones) });
    this._loadZoneSnapshot(s.json);
    this.emit('zoneMsg', '已撤销：' + s.label);
    return true;
  }

  redoZone() {
    const s = this.redoStack.pop();
    if (!s) { this.emit('zoneMsg', '没有可重做的操作'); return false; }
    this.undoStack.push({ label: s.label, json: JSON.stringify(this.zones) });
    this._loadZoneSnapshot(s.json);
    this.emit('zoneMsg', '已重做：' + s.label);
    return true;
  }

  zonePoly(z) {
    if (!this._polyCache) this._polyCache = new Map();
    let p = this._polyCache.get(z.id);
    if (!p) { p = sampleNodes(z.nodes, true); this._polyCache.set(z.id, p); }
    return p;
  }

  /** 兼容旧调用：判断点是否在某区域内 */
  static pointInZone(z, wx, wy) {
    return pointInPoly(wx, wy, sampleNodes(z.nodes, true));
  }

  /** 可走判定：有绿区就必须在绿区内；红区一律不可进入 */
  isWalkable(wx, wy) {
    const walk = this.zones.filter((z) => z.type === 'walk' && z.nodes.length >= 3);
    if (walk.length && !walk.some((z) => pointInPoly(wx, wy, this.zonePoly(z)))) return false;
    const block = this.zones.filter((z) => z.type === 'block' && z.nodes.length >= 3);
    if (block.some((z) => pointInPoly(wx, wy, this.zonePoly(z)))) return false;
    return true;
  }

  zoneBounds() {
    if (!this.zones.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const z of this.zones) {
      for (const n of z.nodes) {
        x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
        x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y);
      }
    }
    return { x0, y0, x1, y1 };
  }

  /** 地图范围：背景图 ∪ 区域，摄像机不越界 */
  mapBounds() {
    const boxes = [];
    const z = this.zoneBounds();
    if (z) boxes.push(z);
    const b = this.bgBounds();
    if (b) boxes.push(b);
    if (!boxes.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const b2 of boxes) {
      x0 = Math.min(x0, b2.x0); y0 = Math.min(y0, b2.y0);
      x1 = Math.max(x1, b2.x1); y1 = Math.max(y1, b2.y1);
    }
    return { x0, y0, x1, y1 };
  }

  /* ---------- 区域渲染（屏幕层，线宽不随缩放变化） ---------- */
  _traceZone(g, nodes, closed, toScreen) {
    const n0 = toScreen(nodes[0]);
    g.moveTo(n0.x, n0.y);
    const count = closed ? nodes.length : nodes.length - 1;
    for (let i = 0; i < count; i++) {
      const a = nodes[i], b = nodes[(i + 1) % nodes.length];
      const c1 = toScreen({ x: a.cp2x, y: a.cp2y });
      const c2 = toScreen({ x: b.cp1x, y: b.cp1y });
      const p1 = toScreen(b);
      g.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, p1.x, p1.y);
    }
  }

  _drawNodes(g, nodes, accent, toScreen) {
    nodes.forEach((n, i) => {
      const p = toScreen(n);
      const c1 = toScreen({ x: n.cp1x, y: n.cp1y });
      const c2 = toScreen({ x: n.cp2x, y: n.cp2y });
      if (Math.hypot(n.cp1x - n.x, n.cp1y - n.y) > 2) {
        g.lineStyle(1, 0xfbbf24, 0.75);
        g.moveTo(p.x, p.y); g.lineTo(c1.x, c1.y);
        g.beginFill(0xfbbf24, 1); g.lineStyle(0);
        g.drawCircle(c1.x, c1.y, 3.5); g.endFill();
      }
      if (Math.hypot(n.cp2x - n.x, n.cp2y - n.y) > 2) {
        g.lineStyle(1, 0xfbbf24, 0.75);
        g.moveTo(p.x, p.y); g.lineTo(c2.x, c2.y);
        g.beginFill(0xfbbf24, 1); g.lineStyle(0);
        g.drawCircle(c2.x, c2.y, 3.5); g.endFill();
      }
      const sel = i === this.selectedNode;
      // 锚点用白底深边，任何底色上都看得清；起点橙色、选中黄色
      g.lineStyle(1.6, 0x0b1220, 1);
      g.beginFill(sel ? 0xfde047 : (i === 0 ? 0xfb923c : 0xffffff), 1);
      g.drawRect(p.x - 5, p.y - 5, 10, 10);
      g.endFill();
      if (sel) {
        g.lineStyle(2, 0x38bdf8, 0.95);
        g.drawRect(p.x - 8, p.y - 8, 16, 16);
      }
    });
  }

  drawZones() {
    const g = this.zoneGfx;
    if (!g) return;
    g.clear();
    // 运行时是成品画面、浏览模式只看动画：都不画规划区域
    if (this.runMode || this.mode !== 'scene') return;
    const toScreen = (n) => this.worldToScreen(n.x, n.y);

    for (const zone of this.zones) {
      const on = zone.id === this.zoneSel;
      if (!zone.visible && !on) continue;
      const walk = zone.type === 'walk';
      const stroke = walk ? 0x36e0a4 : 0xff5470;
      const a = (zone.opacity != null ? zone.opacity : 100) / 100;
      const fill = walk ? 0x14b981 : 0xe11d48;
      g.lineStyle(on ? 2.4 : 1.5, on ? 0xffffff : stroke, on ? 1 : 0.85 * a);
      g.beginFill(fill, (on ? 0.26 : 0.15) * a);
      this._traceZone(g, zone.nodes, true, toScreen);
      g.closePath();
      g.endFill();
      if (on && !zone.locked) this._drawNodes(g, zone.nodes, stroke, toScreen);
      // 边线加节点预览：白色小圆 + 加号
      if (this.edgeHover && this.edgeHover.zoneId === zone.id) {
        const hp = toScreen(this.edgeHover);
        g.lineStyle(2, 0xffffff, 0.95);
        g.beginFill(0x22d3ee, 1);
        g.drawCircle(hp.x, hp.y, 8);
        g.endFill();
        g.lineStyle(2.2, 0x062a33, 1);
        g.moveTo(hp.x - 4.2, hp.y); g.lineTo(hp.x + 4.2, hp.y);
        g.moveTo(hp.x, hp.y - 4.2); g.lineTo(hp.x, hp.y + 4.2);
      }
    }

    // 逐点绘制草稿
    if (this.zoneDraft && this.zoneDraft.length) {
      const walk = this.tool !== 'block';
      const col = walk ? 0x36e0a4 : 0xff5470;
      g.lineStyle(2.2, col, 1);
      this._traceZone(g, this.zoneDraft, false, toScreen);
      if (this.mouseWorld) {
        const last = toScreen(this.zoneDraft[this.zoneDraft.length - 1]);
        const m = toScreen(this.mouseWorld);
        g.lineStyle(1.4, col, 0.55);
        g.moveTo(last.x, last.y); g.lineTo(m.x, m.y);
        if (this.zoneDraft.length >= 2) {
          const first = toScreen(this.zoneDraft[0]);
          g.lineStyle(1, col, 0.3);
          g.moveTo(m.x, m.y); g.lineTo(first.x, first.y);
        }
      }
      this._drawNodes(g, this.zoneDraft, col, toScreen);
    }

    // 矩形 / 圆形拖拽预览
    if (this.zoneShape) {
      const d = this.zoneShape;
      const a = this.worldToScreen(Math.min(d.x0, d.x1), Math.min(d.y0, d.y1));
      const b = this.worldToScreen(Math.max(d.x0, d.x1), Math.max(d.y0, d.y1));
      const w = b.x - a.x, h = b.y - a.y;
      const walk = d.type !== 'block';
      g.beginFill(walk ? 0x14b981 : 0xe11d48, 0.26);
      g.lineStyle(2, walk ? 0x36e0a4 : 0xff5470, 0.95);
      if (d.mode === 'circle') g.drawEllipse(a.x + w / 2, a.y + h / 2, Math.abs(w) / 2, Math.abs(h) / 2);
      else g.drawRect(a.x, a.y, w, h);
      g.endFill();
    }

    if (this.showCamFrame) this._drawCamFrame(g);
  }

  /** 游玩时相机会看到多大范围 —— 直接在编辑画布上框出来 */
  _drawCamFrame(g) {
    const inst = this.followTargetInst();
    const pz = clampNum(this.follow.zoom * (this.viewFit || 1), 0.08, 8, 1.35);
    const halfW = this.viewW / (2 * pz);
    const halfH = this.viewH / (2 * pz);
    const base = inst ? this.footWorld(inst) : { x: this.cam.x, y: this.cam.y };
    let cx = base.x + (this.follow.offsetX || 0);
    let cy = base.y + (this.follow.offsetY || 0);
    const mb = this.mapBounds();
    if (mb && this.follow.clamp) {
      cx = Math.min(mb.x1 - halfW, Math.max(mb.x0 + halfW, cx));
      cy = Math.min(mb.y1 - halfH, Math.max(mb.y0 + halfH, cy));
    }
    const a = this.worldToScreen(cx - halfW, cy - halfH);
    const b = this.worldToScreen(cx + halfW, cy + halfH);

    g.lineStyle(1, 0x60a5fa, 0.42);
    g.drawRect(a.x, a.y, b.x - a.x, b.y - a.y);
    // 四角加粗，像取景框
    const L = Math.min(26, (b.x - a.x) * 0.18, (b.y - a.y) * 0.18);
    g.lineStyle(2.4, 0x93c5fd, 0.95);
    const corner = (x, y, dx, dy) => { g.moveTo(x, y + dy * L); g.lineTo(x, y); g.lineTo(x + dx * L, y); };
    corner(a.x, a.y, 1, 1);
    corner(b.x, a.y, -1, 1);
    corner(a.x, b.y, 1, -1);
    corner(b.x, b.y, -1, -1);
    // 跟随目标脚下打个点
    if (inst) {
      const f = this.worldToScreen(base.x, base.y);
      g.lineStyle(0);
      g.beginFill(0x60a5fa, 0.85);
      g.drawCircle(f.x, f.y, 3.5);
      g.endFill();
    }
  }

  /* ---------- 区域命中 ---------- */
  /** 命中锚点/控制柄：返回 {zone, index, handle} */
  hitZoneNode(sx, sy, onlySelected) {
    const z = onlySelected ? this.getZone(this.zoneSel) : null;
    const list = onlySelected ? (z ? [z] : []) : [...this.zones].reverse();
    for (const zone of list) {
      if (!zone.visible || zone.locked) continue;
      for (let i = zone.nodes.length - 1; i >= 0; i--) {
        const n = zone.nodes[i];
        const p = this.worldToScreen(n.x, n.y);
        // 先判控制柄（参考站同序）：控制柄靠近锚点时优先编辑曲线
        const c1 = this.worldToScreen(n.cp1x, n.cp1y);
        if (Math.hypot(n.cp1x - n.x, n.cp1y - n.y) > 2 && Math.hypot(sx - c1.x, sy - c1.y) <= 9) {
          return { zone, index: i, handle: 'cp1' };
        }
        const c2 = this.worldToScreen(n.cp2x, n.cp2y);
        if (Math.hypot(n.cp2x - n.x, n.cp2y - n.y) > 2 && Math.hypot(sx - c2.x, sy - c2.y) <= 9) {
          return { zone, index: i, handle: 'cp2' };
        }
        if (Math.hypot(sx - p.x, sy - p.y) <= 11) return { zone, index: i, handle: 'anchor' };
      }
    }
    return null;
  }

  /** 命中区域内部（后添加的优先） */
  hitZone(sx, sy) {
    const p = this.screenToWorld(sx, sy);
    for (let i = this.zones.length - 1; i >= 0; i--) {
      const z = this.zones[i];
      if (!z.visible || z.locked) continue;
      if (pointInPoly(p.x, p.y, this.zonePoly(z))) return z;
    }
    return null;
  }

  /** 点边线 → 插入新节点，返回 {zone, index} */
  insertNodeOnEdge(zone, sx, sy, threshold) {
    const p = this.screenToWorld(sx, sy);
    const tol = threshold != null ? threshold : 11 / this.cam.z;
    const near = nearestEdgePoint(zone.nodes, p.x, p.y, true, tol);
    if (!near) return null;
    return this._insertOnEdge(zone, near.i, near.t);
  }

  /**
   * 在第 i 段的 t 处插节点（de Casteljau 拆分）。
   * 直接 splice 一个 cp=锚点 的新节点会把曲线变成折角，这里保证插入前后形状完全一致。
   */
  _insertOnEdge(zone, i, t) {
    const nodes = zone.nodes;
    const a = nodes[i], b = nodes[(i + 1) % nodes.length];
    const lerp = (p, q, k) => ({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k });
    const P0 = { x: a.x, y: a.y }, P1 = { x: a.cp2x, y: a.cp2y };
    const P2 = { x: b.cp1x, y: b.cp1y }, P3 = { x: b.x, y: b.y };
    const p01 = lerp(P0, P1, t), p12 = lerp(P1, P2, t), p23 = lerp(P2, P3, t);
    const p012 = lerp(p01, p12, t), p123 = lerp(p12, p23, t);
    const mid = lerp(p012, p123, t);

    this.pushZoneUndo('插入节点');
    a.cp2x = p01.x; a.cp2y = p01.y;
    b.cp1x = p23.x; b.cp1y = p23.y;
    const n = { x: mid.x, y: mid.y, cp1x: p012.x, cp1y: p012.y, cp2x: p123.x, cp2y: p123.y };
    nodes.splice(i + 1, 0, n);

    this.invalidateZones();
    this.zoneSel = zone.id;
    this.selectedNode = i + 1;
    this.drawZones();
    this.emit('zoneMsg', '已插入节点，按住可直接拖动');
    return { zone, index: i + 1 };
  }

  /** 工具栏「＋节点」：在选中区域最长的一条边上插点 */
  addNodeToSelected() {
    const z = this.getZone(this.zoneSel);
    if (!z) { this.emit('zoneMsg', '先选中一个区域'); return null; }
    if (z.locked) { this.emit('zoneMsg', '该区域已锁定'); return null; }
    const poly = this.zonePoly(z);
    let best = { len: -1, i: 0 };
    for (let i = 0; i < z.nodes.length; i++) {
      const a = poly[i % poly.length], b = poly[(i + 1) % poly.length];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len > best.len) best = { len, i };
    }
    return this._insertOnEdge(z, best.i, 0.5);
  }

  /** 只有「区域工具 + 节点子模式」才允许点边线加点，避免选择时误加点 */
  zoneNodeMode() {
    return this.tool !== 'select' && this.zoneSub === 'node' && this.mode === 'scene' && !this.runMode;
  }

  /** 鼠标位置附近的边（给「+」预览与点击插点用） */
  updateEdgeHover(sx, sy) {
    if (this._drag || this.zoneDraft) return;
    if (!this.zoneNodeMode()) {
      if (this.edgeHover) { this.edgeHover = null; this.drawZones(); }
      return;
    }
    const nh = this.hitZoneNode(sx, sy, false);
    if (nh) {
      if (this.edgeHover) { this.edgeHover = null; this.drawZones(); }
      return;
    }
    const p = this.screenToWorld(sx, sy);
    const tol = 11 / this.cam.z;
    const sel = this.getZone(this.zoneSel);
    const order = sel ? [sel] : [];
    for (let i = this.zones.length - 1; i >= 0; i--) {
      const z = this.zones[i];
      if (z !== sel) order.push(z);
    }
    let found = null;
    for (const z of order) {
      if (!z.visible || z.locked) continue;
      const near = nearestEdgePoint(z.nodes, p.x, p.y, true, tol);
      if (near) { found = { zoneId: z.id, i: near.i, t: near.t, x: near.x, y: near.y }; break; }
    }
    const prev = this.edgeHover;
    this.edgeHover = found;
    const changed = (!prev !== !found)
      || (prev && found && (prev.zoneId !== found.zoneId || Math.hypot(prev.x - found.x, prev.y - found.y) > 1.2));
    if (changed) this.drawZones();
  }

  /** 删除选中节点（至少保留 3 个） */
  deleteSelectedNode() {
    const z = this.getZone(this.zoneSel);
    if (!z || this.selectedNode < 0) return false;
    if (z.nodes.length <= 3) { this.emit('zoneMsg', '多边形至少需保留 3 个节点'); return false; }
    this.pushZoneUndo('删除顶点');
    z.nodes.splice(this.selectedNode, 1);
    this.selectedNode = -1;
    this.invalidateZones();
    this.drawZones();
    this.emit('zones', this.zones);
    this.emit('zoneMsg', '已删除该顶点');
    return true;
  }

  /** 右键按屏幕坐标删节点 */
  deleteNodeAt(sx, sy) {
    const hit = this.hitZoneNode(sx, sy, false);
    if (!hit) return false;
    const z = hit.zone;
    if (z.nodes.length <= 3) { this.emit('zoneMsg', '多边形至少需保留 3 个节点'); return false; }
    this.pushZoneUndo('删除节点');
    z.nodes.splice(hit.index, 1);
    this.zoneSel = z.id;
    this.selectedNode = -1;
    this.invalidateZones();
    this.drawZones();
    this.emit('zones', this.zones);
    this.emit('zoneMsg', '已删除该节点');
    return true;
  }

  /** 闭合逐点绘制 */
  finishDraft() {
    if (!this.zoneDraft || this.zoneDraft.length < 3) { this.zoneDraft = null; this.drawZones(); return null; }
    const nodes = this.zoneDraft;
    this.zoneDraft = null;
    const z = this.addZone({ type: this.tool === 'block' ? 'block' : 'walk', nodes: nodes.map((n) => ({ ...n })) });
    this.setZoneSub('select');
    this.emit('zoneMsg', '已创建【' + z.name + '】，切回选中/编辑模式');
    return z;
  }

  cancelDraft() {
    if (!this.zoneDraft) return false;
    this.zoneDraft = null;
    this.drawZones();
    return true;
  }

  setZoneSub(mode) {
    if (this.zoneDraft && this.zoneDraft.length >= 3 && mode !== 'draw_points') this.finishDraft();
    if (mode !== 'draw_points') this.zoneDraft = null;
    if (mode !== 'node') this.edgeHover = null;
    this.zoneSub = mode;
    this.drawZones();
    this.emit('zoneSub', mode);
  }

  setZoneTool(tool) {
    if (tool !== 'walk' && tool !== 'block' && tool !== 'select') return;
    if (this.zoneDraft && this.zoneDraft.length >= 3) this.finishDraft();
    this.zoneDraft = null;
    this.zoneShape = null;
    this.edgeHover = null;
    this.tool = tool;
    this.selectedNode = -1;
    if (tool === 'select') this.zoneSel = null;
    this.drawZones();
    this.emit('zoneTool', tool);
  }

  /* ---------- 背景 ---------- */
  async setBackground(bg) {
    if (this.bgSprite) { this.bgLayer.removeChild(this.bgSprite); this.bgSprite.destroy({ texture: false, baseTexture: false }); this.bgSprite = null; }
    this.env.bg = bg || null;
    if (!bg) return;
    if (bg.type === 'image') {
      const tex = PIXI.Texture.from(fileUrl(bg.id));
      await new Promise((res) => {
        if (tex.baseTexture.valid) return res();
        tex.baseTexture.once('loaded', res);
        setTimeout(res, 4000);
      });
      const sp = new PIXI.Sprite(tex);
      sp.anchor.set(0.5, 0.5);
      // 让背景高度对齐一个合理的世界尺度（宽高比保留）
      const targetW = 1600;
      const s = targetW / (tex.width || 1);
      sp.scale.set(s);
      sp.position.set(0, 0);
      sp.zIndex = -100;
      this.bgLayer.addChild(sp);
      this.bgSprite = sp;
    }
  }

  /**
   * 背景的世界包围盒。
   * 必须纯世界坐标算 —— 早先用 getBounds()（屏幕坐标）反推，拿到的是上一帧相机矩阵的
   * 结果，于是 mapBounds() 会随「相机这一帧移动了多少」抖动，夹紧值变成移动目标，
   * 角色顶住可行走区边缘时相机会无限小幅来回晃（实测每帧反向约 0.2 世界单位）。
   */
  bgBounds() {
    const sp = this.bgSprite;
    if (!sp) return null;
    const tex = sp.texture;
    const w = (tex ? tex.width : 0) * Math.abs(sp.scale.x);
    const h = (tex ? tex.height : 0) * Math.abs(sp.scale.y);
    if (!w || !h) return null;
    const ax = sp.anchor ? sp.anchor.x : 0;
    const ay = sp.anchor ? sp.anchor.y : 0;
    // bgLayer 恒等变换，所以 sprite 的 x/y/scale 就是世界坐标
    return {
      x0: sp.x - w * ax,
      y0: sp.y - h * ay,
      x1: sp.x + w * (1 - ax),
      y1: sp.y + h * (1 - ay),
    };
  }

  /* ---------- 视图适配 ---------- */
  fit(padding = 80, instant = false) {
    const boxes = [];
    for (const inst of this.instances) {
      if (inst.hidden) continue;
      const b = inst.spine.getBounds();
      if (!b || b.width <= 0) continue;
      const z = this.cam.z;
      boxes.push({
        x0: this.cam.x + (b.x - this.viewW / 2) / z,
        y0: this.cam.y + (b.y - this.viewH / 2) / z,
        x1: this.cam.x + (b.x + b.width - this.viewW / 2) / z,
        y1: this.cam.y + (b.y + b.height - this.viewH / 2) / z,
      });
    }
    const bg = this.bgBounds();
    if (bg) boxes.push(bg);
    if (!boxes.length) {
      this.setCamera(0, 0, 1, instant);
      return;
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const b of boxes) {
      x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0);
      x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1);
    }
    const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
    const z = Math.min((this.viewW - padding * 2) / w, (this.viewH - padding * 2) / h);
    this.setCamera((x0 + x1) / 2, (y0 + y1) / 2, Math.min(z, 12), instant);
  }

  focusInst(inst, instant = false) {
    if (!inst) return;
    const b = inst.spine.getBounds();
    const z = this.cam.z;
    const cx = this.cam.x + (b.x + b.width / 2 - this.viewW / 2) / z;
    const cy = this.cam.y + (b.y + b.height / 2 - this.viewH / 2) / z;
    const worldW = Math.max(1, b.width / z);
    const worldH = Math.max(1, b.height / z);
    const zTarget = Math.min((this.viewW - 200) / worldW, (this.viewH - 200) / worldH, 12);
    this.setCamera(cx, cy, Math.max(0.02, zTarget), instant);
  }

  /** 只把对象移到视野中心，不改缩放（切换资源时保持用户上次的缩放） */
  centerOn(inst) {
    if (!inst) return;
    const b = inst.spine.getBounds();
    const z = this.cam.z;
    const cx = this.cam.x + (b.x + b.width / 2 - this.viewW / 2) / z;
    const cy = this.cam.y + (b.y + b.height / 2 - this.viewH / 2) / z;
    this.setCamera(cx, cy, z, true);
  }

  /* ---------- 主循环 ---------- */
  tick() {
    const dt = Math.min(0.05, this.app.ticker.deltaMS / 1000);
    const c = this.cam;

    if (this.runMode) {
      // 运行时：角色位移 + 摄像机跟随接管视角
      this.stepMove(dt);
      this.updateCameraFollow(dt);
    } else {
      // 编辑时：相机缓动（仅 setCamera 跳转用）
      if (Math.abs(c.x - c.tx) > 1e-3 || Math.abs(c.y - c.ty) > 1e-3 || Math.abs(c.z - c.tz) > 1e-5) {
        const k = 1 - Math.exp(-dt * 14);
        c.x += (c.tx - c.x) * k;
        c.y += (c.ty - c.y) * k;
        c.z += (c.tz - c.z) * k;
        this.applyCamera();
        this.emit('camera', c);
      }
      // 兼容旧的单方向按住位移
      for (const inst of this.instances) {
        if (!inst.holdMove) continue;
        inst.x += inst.holdMove.dir * inst.holdMove.speed * dt;
        this.applyTransform(inst);
      }
    }

    if (this.playing) {
      for (const inst of this.instances) {
        if (inst.hidden) continue;
        inst.spine.update(dt * this.speed);
      }
    }

    this.drawGizmo();

    this._timeMonitor += dt;
    if (this._timeMonitor > 0.08) {
      this._timeMonitor = 0;
      this.emit('tick', dt);
    }
  }

  /* ---------- 角色移动（WASD 八方向） ---------- */
  /**
   * 角色脚底（世界坐标）：水平取骨骼原点，垂直取贴图最低边。
   * 偏移量缓存成世界单位 —— 动画换帧时包围盒会跳动，实时算会让碰撞点上下乱窜、直接穿墙。
   */
  footWorld(inst) {
    if (inst.footOffY == null) {
      const b = inst.spine.getBounds();
      if (!b || (!b.width && !b.height)) { inst.footOffY = 0; return { x: inst.x, y: inst.y }; }
      const z = this.cam.z;
      const oy = this.viewH / 2 + (inst.y - this.cam.y) * z;
      inst.footOffY = (b.y + b.height - oy) / z;
    }
    return { x: inst.x, y: inst.y + inst.footOffY };
  }

  followTargetInst() {
    const active = this.get(this.activeCharId);
    if (active && !active.hidden) return active;
    const want = this.followId ? this.get(this.followId) : null;
    if (want && !want.hidden) return want;
    return this.instances.find((i) => i.control && !i.hidden && i.cat !== '特效') || null;
  }

  /** 唯一受控角色：运行时 WASD 只动它，其它摆在场景里的角色保持不动 */
  stepMove(dt) {
    const inst = this.get(this.activeCharId);
    if (!inst || inst.hidden || inst.cat === '特效' || inst.cat === '物品') return;

    const k = this.keys;
    let dx = 0, dy = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) dy -= 1;
    if (k.has('KeyS') || k.has('ArrowDown')) dy += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) dx -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) dx += 1;
    // 键盘没按时用摇杆的模拟量（推得越远走得越快）
    if (!dx && !dy && this.moveVec && (this.moveVec.x || this.moveVec.y)) {
      dx = this.moveVec.x; dy = this.moveVec.y;
    }
    const pressed = Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001;
    // 动作允许「边走边放」时，走动不再抢回动作动画
    const actLock = !!(inst.act && inst.act.moveOk);

    if (!pressed) {
      if (inst.moving) {
        inst.moving = false;
        const idle = inst.idleAnim || pickIdle(inst.data.animations || []);
        if (!actLock && idle && inst.anim !== idle) this.play(inst, idle, true);
      }
      return;
    }

    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const mag = Math.min(1, len);            // 摇杆推到一半就走一半速度
    const speed = (inst.speed != null ? inst.speed : 260) * mag;
    const vs = inst.vScale != null ? inst.vScale : 0.86;
    const f = this.footWorld(inst);
    const stepX = ux * speed * dt;
    const stepY = uy * speed * vs * dt;

    let nx = f.x, ny = f.y;
    // 整步 → 分轴滑动（贴着墙走不会卡死）
    if (this.isWalkable(f.x + stepX, f.y + stepY)) { nx += stepX; ny += stepY; }
    else if (this.isWalkable(f.x + stepX, f.y)) { nx += stepX; }
    else if (this.isWalkable(f.x, f.y + stepY)) { ny += stepY; }

    const ddx = nx - f.x, ddy = ny - f.y;
    const canMove = !!(ddx || ddy);
    if (canMove) { inst.x += ddx; inst.y += ddy; }
    if (ux < -0.05) inst.flip = !inst.baseFlip;
    else if (ux > 0.05) inst.flip = !!inst.baseFlip;

    const want = canMove ? inst.moveAnim : (inst.idleAnim || pickIdle(inst.data.animations || []));
    if (!actLock && want && inst.anim !== want) this.play(inst, want, true);
    inst.moving = canMove;
    this.applyTransform(inst);
  }

  /** 指定唯一受控角色；场景里其他角色不会再跟着动 */
  setActiveChar(id) {
    const inst = this.get(id);
    if (!inst || inst.cat === '特效') return null;
    this.activeCharId = id;
    for (const i of this.instances) i.control = (i.id === id);
    if (this.selectedId !== id) {
      this.selectedId = id;
      this.emit('select', inst);
    }
    this.emit('activeChar', inst);
    this.emit('objects', this.instances);
    return inst;
  }

  /* ---------- 摄像机跟随 ---------- */
  /** 立即按当前视野系数落到目标缩放（移动端进游戏时避免从编辑视角缓慢拉近） */
  applyViewFit(instant) {
    this.viewFit = this.viewFit || 1;
    const z = clampNum(this.follow.zoom * this.viewFit, 0.08, 8, 1.35);
    if (instant) {
      this.cam.z = z; this.cam.tz = z;
      this.applyCamera();
      this.emit('camera', this.cam);
    }
  }

  applyFollowCfg(cfg) {
    if (!cfg) return;
    Object.assign(this.follow, {
      on: cfg.on !== false,
      zoom: clampNum(cfg.zoom, 0.15, 6, 1.35),
      smooth: clampNum(cfg.smooth, 0.01, 1, 0.12),
      offsetX: clampNum(cfg.offsetX, -4000, 4000, 0),
      offsetY: clampNum(cfg.offsetY, -4000, 4000, -60),
      deadX: clampNum(cfg.deadX, 0, 2000, 90),
      deadY: clampNum(cfg.deadY, 0, 2000, 70),
      clamp: cfg.clamp !== false,
    });
  }

  enterRun() {
    this._editCam = { x: this.cam.x, y: this.cam.y, z: this.cam.z };
    this.runMode = true;
    this.keys.clear();
    this.moveVec = { x: 0, y: 0 };
    this.zoneSel = null;
    this.select(null);
    this.drawZones();
    this.drawGrid();
    // 角色如果站在绿区外，开跑时先拽进最近的绿区，不然一步也走不动
    const active = this.get(this.activeCharId);
    if (active && !active.hidden) this.snapIntoWalkable(active);
  }

  snapIntoWalkable(inst) {
    const walk = this.zones.filter((z) => z.type === 'walk' && z.nodes.length >= 3);
    if (!walk.length) return;
    const f = this.footWorld(inst);
    if (this.isWalkable(f.x, f.y)) return;
    let best = null;
    for (const z of walk) {
      const b = z.nodes.reduce((a, n) => ({
        x0: Math.min(a.x0, n.x), y0: Math.min(a.y0, n.y),
        x1: Math.max(a.x1, n.x), y1: Math.max(a.y1, n.y),
      }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      if (!this.isWalkable(cx, cy)) continue;
      const d = Math.hypot(cx - f.x, cy - f.y);
      if (!best || d < best.d) best = { d, cx, cy };
    }
    if (!best) return;
    inst.x += best.cx - f.x;
    inst.y += best.cy - f.y;
    this.applyTransform(inst);
  }

  exitRun() {
    this.runMode = false;
    this.keys.clear();
    this.moveVec = { x: 0, y: 0 };
    for (const inst of this.instances) {
      // 退出游玩时如果还在走路，把姿势收回待机，别留着走路帧
      if (inst.moving) {
        const idle = inst.idleAnim || pickIdle(inst.data.animations || []);
        if (idle) {
          inst.spine.state.setAnimation(0, idle, true);
          inst.anim = idle; inst.loop = true;
        }
      }
      inst.moving = false;
    }
    if (this._editCam) {
      const c = this._editCam;
      this.setCamera(c.x, c.y, c.z, true);
      this._editCam = null;
    }
    this.drawZones();
    this.drawGrid();
  }

  updateCameraFollow(dt) {
    const cfg = this.follow;
    const c = this.cam;
    if (!cfg.on) return;
    const inst = this.followTargetInst();

    // 视野缩放（viewFit 由移动端按视口换算，桌面为 1）
    let tz = clampNum(cfg.zoom * (this.viewFit || 1), 0.08, 8, 1.35);
    // 视口比地图还大时会有大片空背景：适当拉近，保证画面铺满
    // （玩家主动拉远视野时 fillScreen=false，允许出现留白）
    if (cfg.clamp && this.fillScreen !== false) {
      const mb0 = this.mapBounds();
      if (mb0) {
        const mw = Math.max(1, mb0.x1 - mb0.x0);
        const mh = Math.max(1, mb0.y1 - mb0.y0);
        const need = Math.max(this.viewW / mw, this.viewH / mh);
        if (need > tz) tz = Math.min(need * 1.02, tz * 2.4);
      }
    }
    c.z += (tz - c.z) * (1 - Math.exp(-dt * 6));

    if (inst) {
      const f = this.footWorld(inst);
      const tx = f.x + cfg.offsetX;
      const ty = f.y + cfg.offsetY;
      // 死区：角色在框内时相机不动，出框才追
      const dzx = Math.max(0, cfg.deadX) / c.z;
      const dzy = Math.max(0, cfg.deadY) / c.z;
      let gx = c.x, gy = c.y;
      if (tx - c.x > dzx) gx = tx - dzx;
      else if (tx - c.x < -dzx) gx = tx + dzx;
      if (ty - c.y > dzy) gy = ty - dzy;
      else if (ty - c.y < -dzy) gy = ty + dzy;

      const s = 1 - Math.exp(-dt * Math.max(0.6, cfg.smooth * 60));
      c.x += (gx - c.x) * s;
      c.y += (gy - c.y) * s;
    }

    // 地图边界：不露出地图外面
    if (cfg.clamp) {
      const mb = this.mapBounds();
      if (mb) {
        const halfW = this.viewW / (2 * c.z);
        const halfH = this.viewH / (2 * c.z);
        const minX = mb.x0 + halfW, maxX = mb.x1 - halfW;
        const minY = mb.y0 + halfH, maxY = mb.y1 - halfH;
        c.x = minX > maxX ? (mb.x0 + mb.x1) / 2 : Math.min(maxX, Math.max(minX, c.x));
        c.y = minY > maxY ? (mb.y0 + mb.y1) / 2 : Math.min(maxY, Math.max(minY, c.y));
      }
    }

    c.tx = c.x; c.ty = c.y; c.tz = c.z;
    this.applyCamera();
    this.emit('camera', c);
  }

  /* ---------- 选中框 ---------- */
  drawGizmo() {
    const g = this.gizmoGfx;
    if (!g) return;
    g.clear();
    const inst = this.selected;
    if (!inst || inst.hidden || this.mode !== 'scene' || this.runMode) { this._gizmo = null; return; }
    const b = inst.spine.getBounds();
    if (!b.width && !b.height) { this._gizmo = null; return; }
    const pad = 2;
    const x = b.x - pad, y = b.y - pad, w = b.width + pad * 2, h = b.height + pad * 2;
    g.lineStyle(1, 0x5b93ff, 0.95);
    g.drawRect(x, y, w, h);
    // 四角
    const hs = 3.5;
    for (const [cx, cy] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
      g.beginFill(0xffffff, 1); g.lineStyle(1, 0x3f7bf0, 1);
      g.drawRect(cx - hs, cy - hs, hs * 2, hs * 2); g.endFill();
    }
    // 旋转柄
    const rx = x + w / 2, ry = y - 22;
    g.lineStyle(1, 0x5b93ff, 0.9); g.moveTo(rx, y); g.lineTo(rx, ry + 5);
    g.beginFill(0x0d1320, 1); g.lineStyle(1.5, 0x5b93ff, 1); g.drawCircle(rx, ry, 5); g.endFill();
    this._gizmo = { x, y, w, h, rx, ry };
  }

  hitTest(sx, sy) {
    for (let i = this.instances.length - 1; i >= 0; i--) {
      const inst = this.instances[i];
      if (inst.hidden) continue;
      if (inst.cat === '特效' && inst.id !== this.selectedId) continue;  // 特效默认可点穿
      const b = inst.spine.getBounds();
      if (sx >= b.x && sx <= b.x + b.width && sy >= b.y && sy <= b.y + b.height) return inst;
    }
    return null;
  }

  /* ---------- 输入 ---------- */
  bindInput() {
    const view = this.app.view;
    const capture = (e) => { try { view.setPointerCapture(e.pointerId); } catch (err) { /* 合成事件没有活动指针 */ } };
    let panning = false, moved = false, last = null;

    const pos = (e) => {
      const r = view.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    view.addEventListener('pointerdown', (e) => {
      if (e.button === 1 || e.button === 2) { e.preventDefault(); }
      const p = pos(e);
      last = p; moved = false;
      this._pointer = p;

      // 空格 + 拖动 = 临时平移画布（任何工具、任何模式下都可用）
      if (this.spaceDown && (e.button === 0 || e.button === 1)) {
        panning = true;
        this._drag = { kind: 'pan' };
        capture(e);
        this.mount.classList.add('grabbing');
        return;
      }
      if (this.inputHook && this.inputHook.down && this.inputHook.down(p, e)) return;

      /* ① 场景编排：区域绘制 / 节点编辑（运行时禁用） */
      if (this.mode === 'scene' && !this.runMode && e.button === 0) {
        const w = this.screenToWorld(p.x, p.y);
        this.mouseWorld = w;

        // 锚点逐点绘制：点起点闭合
        if (this.tool !== 'select' && this.zoneSub === 'draw_points') {
          const draft = this.zoneDraft || (this.zoneDraft = []);
          if (draft.length >= 3) {
            const first = this.worldToScreen(draft[0].x, draft[0].y);
            if (Math.hypot(p.x - first.x, p.y - first.y) <= 11) { this.finishDraft(); capture(e); return; }
          }
          draft.push(mkNode(w.x, w.y));
          this.selectedNode = draft.length - 1;
          this.drawZones();
          this.emit('zoneDraft', draft.length);
          capture(e);
          return;
        }

        // 拖拉矩形 / 圆形
        if (this.tool !== 'select' && (this.zoneSub === 'draw_rect' || this.zoneSub === 'draw_circle')) {
          this.zoneShape = {
            mode: this.zoneSub === 'draw_rect' ? 'rect' : 'circle',
            type: this.tool, x0: w.x, y0: w.y, x1: w.x, y1: w.y,
          };
          this.zoneSel = null;
          this.selectedNode = -1;
          capture(e);
          return;
        }

        // 区域工具下优先抓锚点/控制柄
        if (this.tool !== 'select') {
          const nh = this.hitZoneNode(p.x, p.y, false);
          if (nh) {
            this.zoneSel = nh.zone.id;
            this.selectedNode = nh.index;
            this._drag = { kind: 'znode', zone: nh.zone, index: nh.index, handle: nh.handle, before: JSON.stringify(this.zones) };
            this.drawZones();
            this.emit('zoneSelect', nh.zone);
            capture(e);
            return;
          }
        }
      }

      // gizmo 手柄
      const gz = this._gizmo;
      if (gz && this.selected && e.button === 0) {
        const inRect = (cx, cy, r) => Math.abs(p.x - cx) <= r && Math.abs(p.y - cy) <= r;
        const corners = {
          nw: [gz.x, gz.y], ne: [gz.x + gz.w, gz.y], sw: [gz.x, gz.y + gz.h], se: [gz.x + gz.w, gz.y + gz.h],
        };
        for (const k in corners) {
          if (inRect(corners[k][0], corners[k][1], 7)) {
            const inst = this.selected;
            this._drag = { kind: 'scale', inst, start: p, scale0: inst.scale,
              center: { x: gz.x + gz.w / 2, y: gz.y + gz.h / 2 } };
            capture(e);
            return;
          }
        }
        if (Math.hypot(p.x - gz.rx, p.y - gz.ry) <= 8) {
          const inst = this.selected;
          this._drag = { kind: 'rotate', inst, start: p, rot0: inst.rot, center: { x: gz.x + gz.w / 2, y: gz.y + gz.h / 2 } };
          capture(e);
          return;
        }
      }

      const hit = this.hitTest(p.x, p.y);
      if (hit && e.button === 0) {
        // 点谁就操控谁；运行时点击也能切换受控角色，但不会拖动它
        this.setActiveChar(hit.id);
        if (this.runMode) { capture(e); return; }
        if (this.mode === 'scene') this.zoneSel = null;
        this._drag = { kind: 'move', inst: hit, start: p, x0: hit.x, y0: hit.y };
        capture(e);
        this.mount.classList.add('grabbing');
        return;
      }

      /* ② 没点中角色 → 节点 / 区域 */
      if (this.mode === 'scene' && !this.runMode && e.button === 0) {
        const nodeMode = this.zoneNodeMode();
        // 先抓已有顶点：拖动锚点 / 控制柄（选择工具也能拖，只是不加点）
        const nh = this.hitZoneNode(p.x, p.y, false);
        if (nh && (this.tool === 'select' || nodeMode || this.zoneSub === 'select')) {
          this.zoneSel = nh.zone.id;
          this.selectedNode = nh.index;
          this.select(null);
          this._drag = { kind: 'znode', zone: nh.zone, index: nh.index, handle: nh.handle, before: JSON.stringify(this.zones) };
          this.drawZones();
          this.emit('zoneSelect', nh.zone);
          capture(e);
          return;
        }
        // 只有节点编辑模式才允许「点边线加点」，且容差只有 9px 屏幕像素
        if (nodeMode) {
          if (!this.edgeHover) this.updateEdgeHover(p.x, p.y);
          if (this.edgeHover) {
            const ez = this.getZone(this.edgeHover.zoneId);
            if (ez && ez.visible && !ez.locked) {
              const h = this.edgeHover;
              const ins = this._insertOnEdge(ez, h.i, h.t);
              if (ins) {
                this.select(null);
                this._drag = { kind: 'znode', zone: ez, index: ins.index, handle: 'anchor', before: JSON.stringify(this.zones), inserted: true };
                this.emit('zoneSelect', ez);
                capture(e);
                return;
              }
            }
          }
        }
        // 区域内部 → 整体平移
        const z = this.hitZone(p.x, p.y);
        if (z) {
          this.zoneSel = z.id;
          this.selectedNode = -1;
          this.select(null);
          this._drag = {
            kind: 'zwhole', zone: z,
            startW: this.screenToWorld(p.x, p.y),
            base: z.nodes.map((n) => ({ ...n })),
            before: JSON.stringify(this.zones),
          };
          this.drawZones();
          this.emit('zoneSelect', z);
          capture(e);
          return;
        }
        if (this.zoneSel) { this.zoneSel = null; this.selectedNode = -1; this.drawZones(); this.emit('zoneSelect', null); }
      }

      if (e.button === 0 || e.button === 1) {
        if (!hit) this.select(null);
        if (this.runMode) { capture(e); return; }   // 运行时相机跟随，屏蔽平移
        panning = true;
        this._drag = { kind: 'pan' };
        capture(e);
        this.mount.classList.add('grabbing');
      }
    });

    view.addEventListener('pointermove', (e) => {
      const p = pos(e);
      if (this.inputHook && this.inputHook.move && this.inputHook.move(p, e)) return;
      this.mouseWorld = this.screenToWorld(p.x, p.y);

      if (this.zoneShape) {
        this.zoneShape.x1 = this.mouseWorld.x;
        this.zoneShape.y1 = this.mouseWorld.y;
        this.drawZones();
        this.emit('zoneHint', {
          px: p.x, py: p.y, kind: 'shape', type: this.zoneShape.type,
          w: Math.round(Math.abs(this.zoneShape.x1 - this.zoneShape.x0)),
          h: Math.round(Math.abs(this.zoneShape.y1 - this.zoneShape.y0)),
        });
        return;
      }
      if (this.zoneDraft) { this.drawZones(); return; }
      if (this._drag) {
        const dx = p.x - last.x, dy = p.y - last.y;
        if (Math.abs(dx) + Math.abs(dy) > 1) moved = true;
        const d = this._drag;
        if (d.kind === 'pan') {
          this.cam.x -= dx / this.cam.z;
          this.cam.y -= dy / this.cam.z;
          this.cam.tx = this.cam.x; this.cam.ty = this.cam.y;
          this.applyCamera();
          this.emit('camera', this.cam);
        } else if (d.kind === 'move') {
          const inst = d.inst;
          inst.x = d.x0 + (p.x - d.start.x) / this.cam.z;
          inst.y = d.y0 + (p.y - d.start.y) / this.cam.z;
          if (e.shiftKey) { // 单轴约束
            if (Math.abs(p.x - d.start.x) > Math.abs(p.y - d.start.y)) inst.y = d.y0;
            else inst.x = d.x0;
          }
          this.applyTransform(inst);
          this.emit('objects', this.instances);
        } else if (d.kind === 'scale') {
          // 以默认中心为基准：离中心越远越大（向外拖=放大，向内拖=缩小）
          const d0 = Math.hypot(d.start.x - d.center.x, d.start.y - d.center.y) || 1;
          const d1 = Math.hypot(p.x - d.center.x, p.y - d.center.y);
          d.inst.scale = Math.max(0.01, d.scale0 * (d1 / d0));
          this.applyTransform(d.inst);
          this.emit('objects', this.instances);
        } else if (d.kind === 'rotate') {
          const a = Math.atan2(p.y - d.center.y, p.x - d.center.x) * 180 / Math.PI;
          let r = d.rot0 + a + 90;
          if (e.shiftKey) r = Math.round(r / 15) * 15;
          d.inst.rot = r;
          this.applyTransform(d.inst);
          this.emit('objects', this.instances);
        } else if (d.kind === 'zwhole') {
          const w = this.screenToWorld(p.x, p.y);
          const dx = w.x - d.startW.x, dy = w.y - d.startW.y;
          d.zone.nodes.forEach((n, i) => {
            const b = d.base[i];
            n.x = b.x + dx; n.y = b.y + dy;
            n.cp1x = b.cp1x + dx; n.cp1y = b.cp1y + dy;
            n.cp2x = b.cp2x + dx; n.cp2y = b.cp2y + dy;
          });
          this.invalidateZones();
          this.drawZones();
        } else if (d.kind === 'znode') {
          const w = this.screenToWorld(p.x, p.y);
          const n = d.zone.nodes[d.index];
          if (n) {
            if (d.handle === 'anchor') {
              const ndx = Math.round(w.x) - n.x, ndy = Math.round(w.y) - n.y;
              n.x += ndx; n.y += ndy;
              n.cp1x += ndx; n.cp1y += ndy;
              n.cp2x += ndx; n.cp2y += ndy;
            } else if (d.handle === 'cp1') {
              n.cp1x = Math.round(w.x); n.cp1y = Math.round(w.y);
            } else if (d.handle === 'cp2') {
              n.cp2x = Math.round(w.x); n.cp2y = Math.round(w.y);
            }
            this.invalidateZones();
            this.drawZones();
            this.emit('zoneHint', {
              px: p.x, py: p.y, kind: 'node', type: d.zone.type,
              w: Math.round(n.x), h: Math.round(n.y),
            });
          }
        }
        last = p;
        return;
      }

      // 悬停光标 + 边线加节点预览
      let cursor = 'default';
      const zoneMode = this.mode === 'scene' && !this.runMode;
      this._pointer = p;
      if (this.zoneNodeMode() && !this.spaceDown) this.updateEdgeHover(p.x, p.y);
      else if (this.edgeHover) { this.edgeHover = null; this.drawZones(); }

      if (this.spaceDown) {
        cursor = this._drag ? 'grabbing' : 'grab';
      } else if (this.cursorOverride && !this._drag) {
        cursor = this.cursorOverride;
      } else if (this.edgeHover) {
        cursor = 'copy';
      } else if (zoneMode && (this.tool === 'walk' || this.tool === 'block')) {
        const nh = this.hitZoneNode(p.x, p.y, false);
        cursor = !nh ? 'crosshair' : (nh.handle === 'anchor' ? 'grab' : 'crosshair');
      } else {
        const gz = this._gizmo;
        if (gz) {
          if (Math.abs(p.x - gz.x) < 7 && Math.abs(p.y - gz.y) < 7) cursor = 'nwse-resize';
          else if (Math.abs(p.x - (gz.x + gz.w)) < 7 && Math.abs(p.y - (gz.y + gz.h)) < 7) cursor = 'nwse-resize';
          else if (Math.abs(p.x - (gz.x + gz.w)) < 7 && Math.abs(p.y - gz.y) < 7) cursor = 'nesw-resize';
          else if (Math.abs(p.x - gz.x) < 7 && Math.abs(p.y - (gz.y + gz.h)) < 7) cursor = 'nesw-resize';
          else if (Math.hypot(p.x - gz.rx, p.y - gz.ry) <= 8) cursor = 'grab';
        }
        if (cursor === 'default') {
          if (this.hitTest(p.x, p.y)) cursor = 'move';
          else if (zoneMode) {
            const nh = this.hitZoneNode(p.x, p.y, false);
            if (nh) cursor = nh.handle === 'anchor' ? 'grab' : 'crosshair';
            else if (this.zoneDraft) cursor = 'crosshair';
            else if (this.hitZone(p.x, p.y)) cursor = 'move';
          }
        }
      }
      view.style.cursor = cursor;
    });

    const endDrag = () => {
      if (this.inputHook && this.inputHook.up) this.inputHook.up();
      if (this.zoneShape) {
        const d = this.zoneShape;
        this.zoneShape = null;
        const x1 = Math.min(d.x0, d.x1), x2 = Math.max(d.x0, d.x1);
        const y1 = Math.min(d.y0, d.y1), y2 = Math.max(d.y0, d.y1);
        const min = 8 / this.cam.z;
        if (x2 - x1 >= min && y2 - y1 >= min) {
          const nodes = d.mode === 'rect'
            ? [mkNode(x1, y1), mkNode(x2, y1), mkNode(x2, y2), mkNode(x1, y2)]
            : circleNodes((x1 + x2) / 2, (y1 + y2) / 2, (x2 - x1) / 2, (y2 - y1) / 2);
          const z = this.addZone({ type: d.type, nodes });
          this.setZoneSub('select');
          this.emit('zoneMsg', '已创建' + (d.mode === 'rect' ? '矩形' : '圆形') + '【' + z.name + '】，切回选中/编辑模式');
        } else this.drawZones();
        this.emit('zoneHint', null);
      }
      if (this._drag && (this._drag.kind === 'znode' || this._drag.kind === 'zwhole')) {
        if (this._drag.before && this._drag.before !== JSON.stringify(this.zones)) {
          this._recordZoneUndo(this._drag.before, this._drag.kind === 'znode' ? '编辑顶点' : '平移区域');
        }
        this.invalidateZones();
        this.emit('zoneHint', null);
        this.emit('zones', this.zones);
      }
      this._drag = null;
      this.mount.classList.remove('grabbing');
      if (this._pointer) this.updateEdgeHover(this._pointer.x, this._pointer.y);
      this.emit('transformEnd');
    };
    view.addEventListener('pointerup', endDrag);
    view.addEventListener('pointercancel', endDrag);
    view.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.mode !== 'scene' || this.runMode) return;
      const p = pos(e);
      // ① 逐点绘制中：右键撤销上一个点
      if (this.zoneDraft && this.zoneDraft.length) {
        this.zoneDraft.pop();
        if (!this.zoneDraft.length) { this.zoneDraft = null; this.emit('zoneDraft', 0); }
        this.drawZones();
        this.emit('zoneMsg', '已撤销上一个点（右键继续撤销 / Esc 退出绘制）');
        return;
      }
      // ② 节点编辑模式下，右键正对着节点 = 删除它（和参考站一致）；否则右键退出工具
      if (this.zoneNodeMode() && this.hitZoneNode(p.x, p.y, false) && this.deleteNodeAt(p.x, p.y)) return;
      // ②.5 选择状态下右键点角色 = 场景对象菜单（删除 / 加入角色库）
      if (this.tool === 'select' && !this.zoneDraft) {
        const inst = this.hitTest(p.x, p.y);
        if (inst) {
          this.select(inst.id);
          if (this.objectMenuHook) this.objectMenuHook(inst, e.clientX, e.clientY);
          return;
        }
      }
      // ③ 放置类工具 / 世界标记选中：右键 = 回到选择状态（由 app 决定）
      if (this.toolCancelHook && this.toolCancelHook()) return;
      // ④ 点在节点上：删除该节点
      if (this.deleteNodeAt(p.x, p.y)) return;
      // ⑤ 否则取消选中（节点 → 区域）
      if (this.selectedNode >= 0) {
        this.selectedNode = -1;
        this.drawZones();
        this.emit('zoneMsg', '已取消节点选中');
        return;
      }
      if (this.zoneSel) {
        this.zoneSel = null;
        this.drawZones();
        this.emit('zoneSelect', null);
        this.emit('zoneMsg', '已取消区域选中');
      }
    });
    view.addEventListener('dblclick', (e) => {
      if (this.mode !== 'scene' || this.runMode) return;
      if (this.tool !== 'select' && this.zoneSub === 'draw_points') {
        e.preventDefault();
        this.finishDraft();
        return;
      }
      // 双击区域内部 → 只有节点编辑模式才在最近的边上加点（避免误触）
      if (!this.zoneNodeMode()) return;
      const p = pos(e);
      const sel = this.getZone(this.zoneSel);
      const hit = this.hitZone(p.x, p.y);
      const z = sel || hit;
      if (!z || z.locked) return;
      const w = this.screenToWorld(p.x, p.y);
      const near = nearestEdgePoint(z.nodes, w.x, w.y, true, Infinity);
      if (!near) return;
      e.preventDefault();
      this.zoneSel = z.id;
      const ins = this._insertOnEdge(z, near.i, near.t);
      if (ins) this.emit('zoneSelect', z);
    });

    // 空格：按住临时平移（输入框里打字时不抢）
    const spaceKey = (e) => {
      if (e.code !== 'Space') return;
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
      if (this.mode !== 'scene' || this.runMode) return;
      e.preventDefault();
      const down = e.type === 'keydown';
      if (this.spaceDown === down) return;
      this.spaceDown = down;
      if (this.mount) this.mount.style.cursor = down ? 'grab' : 'default';
      if (!down) this.mount.classList.remove('grabbing');
    };
    window.addEventListener('keydown', spaceKey);
    window.addEventListener('keyup', spaceKey);
    window.addEventListener('blur', () => { this.spaceDown = false; if (this.mount) this.mount.style.cursor = 'default'; });

    view.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = pos(e);
      const factor = Math.pow(1.0016, -e.deltaY * (e.deltaMode === 1 ? 16 : 1));
      this.zoomAt(factor, p.x, p.y);
    }, { passive: false });

    // 拖放资源到舞台
    const wrap = this.mount;
    wrap.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    wrap.addEventListener('drop', (e) => {
      e.preventDefault();
      const id = e.dataTransfer.getData('text/spine-asset');
      if (!id) return;
      const p = pos(e);
      this.emit('dropAsset', { assetId: id, world: this.screenToWorld(p.x, p.y) });
    });
  }

  resize() {
    if (!this.app) return;
    this.app.renderer.resize(this.mount.clientWidth, this.mount.clientHeight);
    this.applyCamera();
  }
}
