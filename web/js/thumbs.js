/* 缩略图：内存缓存 + 磁盘缓存（/api/thumb），串行生成避免卡顿 */
import { loadSkeleton, pickIdle } from './engine.js';

const mem = new Map();        // assetId -> dataURL
const pending = new Map();    // assetId -> [callbacks]
const queue = [];
let running = false;
let engineRef = null;

const SIZE = 112;
let staticHandler = null;

export function initThumbs(engine) { engineRef = engine; }
export function onStatic(fn) { staticHandler = fn; }

function thumbUrl(key) { return '/api/thumb?id=' + encodeURIComponent(key); }

export function thumbSrc(asset) {
  if (mem.has(asset.id)) return mem.get(asset.id);
  return thumbUrl(asset.thumbKey);
}

function saveThumb(id, dataUrl) {
  fetch('/api/thumb?id=' + encodeURIComponent(id), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, dataUrl }),
  }).catch(() => {});
}

function score(pixels) {
  let ink = 0, colored = 0;
  const total = pixels.length / 4;
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3];
    if (a <= 24) continue;
    ink++;
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx > 12 && (mx - mn) / mx > 0.1) colored++;
  }
  const cov = ink / total;
  const col = ink ? colored / ink : 0;
  return { cov, col, score: cov * (0.3 + col) };
}

function renderSample(sp, renderer) {
  const rt = PIXI.RenderTexture.create({ width: SIZE, height: SIZE });
  const holder = new PIXI.Container();
  const spine = sp;

  let lb = spine.getLocalBounds();
  if (!lb.width || !lb.height) { spine.update(0.5); lb = spine.getLocalBounds(); }
  const w = Math.max(1, lb.width), h = Math.max(1, lb.height);
  const s = Math.min((SIZE * 0.94) / w, (SIZE * 0.94) / h);
  spine.scale.set(s);
  holder.addChild(spine);
  spine.position.set(SIZE / 2 - (lb.x + w / 2) * s, SIZE / 2 - (lb.y + h / 2) * s);

  renderer.render(holder, rt);
  const px = renderer.extract.pixels(rt);
  const sc = score(px);
  const url = sc.cov > 0.0015 ? renderer.extract.canvas(rt).toDataURL('image/png') : null;

  holder.removeChild(spine);
  rt.destroy(true);
  return { url, cov: sc.cov, col: sc.col, score: sc.score };
}

async function generate(asset) {
  const engine = engineRef;
  const data = await loadSkeleton(asset);

  if (!data.animations || !data.animations.length) {
    asset.static = true;
    if (staticHandler) staticHandler(asset);
    return null;
  }

  const sp = new PIXI.spine.Spine(data);
  sp.autoUpdate = false;
  const defSkin = data.defaultSkin || (data.skins && data.skins[0]);
  if (defSkin) { sp.skeleton.setSkin(defSkin); sp.skeleton.setToSetupPose(); }

  try {
    const stage = engine.app.stage;
    sp.position.set(-99999, -99999);
    stage.addChild(sp);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    stage.removeChild(sp);
  } catch (e) {}

  const anims = data.animations || [];
  const idle = pickIdle(anims);
  const order = [];
  if (idle) order.push(idle);
  for (const a of anims) { if (order.length >= 8) break; if (!order.includes(a.name)) order.push(a.name); }

  const countAttachments = () => sp.skeleton.slots.reduce((n, s2) => n + (s2.getAttachment() ? 1 : 0), 0);
  let best = null;

  const TIMES = [0.45, 0.2, 0.7, 0.05];
  for (const name of order.slice(0, 6)) {
    const a = anims.find((x) => x.name === name);
    const dur = (a && a.duration) || 0.4;
    let usable = false;
    for (const f of TIMES) {
      try {
        sp.state.clearTracks();
        sp.skeleton.setToSetupPose();
        sp.state.setAnimation(0, name, false);
        sp.update(Math.max(0.001, dur * f));
        if (!usable) {
          if (countAttachments() < 3) break;
          usable = true;
        }
        const r = renderSample(sp, engine.app.renderer);
        if (r.url && (!best || r.score > best.score)) best = r;
        if (best && best.cov > 0.14 && best.col > 0.3) break;
      } catch (e) { /* 跳过 */ }
    }
    if (best && best.cov > 0.14 && best.col > 0.3) break;
  }

  if (!best) {
    try {
      sp.state.clearTracks();
      sp.skeleton.setToSetupPose();
      sp.update(0.001);
      const r = renderSample(sp, engine.app.renderer);
      if (r.url) best = r;
    } catch (e) {}
  }

  sp.destroy({ children: true, texture: false, baseTexture: false });
  if (best) return best.url;
  return regionFallback(data);
}

function regionFallback(data) {
  let pick = null;
  const scan = (att) => {
    const r = att && att.region;
    if (!r || !r.texture) return;
    const f = r.texture.frame;
    const area = (f.width || 0) * (f.height || 0);
    if (!pick || area > pick.area) pick = { region: r, frame: f, area };
  };
  for (const skin of (data.skins || []).filter(Boolean)) {
    if (!skin.attachments) continue;
    for (const map of skin.attachments) {
      if (!map) continue;
      const vals = typeof map.values === 'function' ? [...map.values()] : Object.values(map);
      vals.forEach(scan);
    }
  }
  if (!pick) return null;
  const bt = pick.region.texture.baseTexture;
  const img = (bt.resource && bt.resource.source) || (bt.resources && bt.resources[0] && bt.resources[0].source);
  if (!img) return null;
  const S = SIZE;
  const cv = document.createElement('canvas');
  cv.width = S; cv.height = S;
  const ctx = cv.getContext('2d');
  const pad = S * 0.06;
  const scale = Math.min((S - pad * 2) / pick.frame.width, (S - pad * 2) / pick.frame.height);
  const w = pick.frame.width * scale, h = pick.frame.height * scale;
  try {
    ctx.drawImage(img, pick.frame.x, pick.frame.y, pick.frame.width, pick.frame.height, (S - w) / 2, (S - h) / 2, w, h);
    const px = ctx.getImageData(0, 0, S, S).data;
    let ink = 0;
    for (let i = 3; i < px.length; i += 4) if (px[i] > 20) ink++;
    if (ink / (S * S) < 0.02) {
      ctx.clearRect(0, 0, S, S);
      const side = Math.min(img.width, img.height);
      const sx = (img.width - side) / 2, sy = (img.height - side) / 2;
      ctx.drawImage(img, sx, sy, side, side, 0, 0, S, S);
    }
  } catch (e) { return null; }
  return cv.toDataURL('image/png');
}

function pump() {
  if (running || !queue.length) return;
  running = true;
  const task = queue.shift();
  const done = (url) => {
    running = false;
    if (!url && !task.asset.static && !task.retried) {
      task.retried = true;
      queue.push(task);
      setTimeout(pump, 500);
      return;
    }
    if (url) {
      mem.set(task.asset.id, url);
      saveThumb(task.asset.thumbKey, url);
    }
    (pending.get(task.asset.id) || []).forEach((cb) => cb(url || null));
    pending.delete(task.asset.id);
    setTimeout(pump, 30);
  };
  generate(task.asset).then(done).catch((e) => { console.warn('[thumb]', task.asset.name, e.stack || e.message); done(null); });
}

export function ensureThumb(asset, cb) {
  if (mem.has(asset.id)) { cb(mem.get(asset.id)); return; }
  if (pending.has(asset.id)) { pending.get(asset.id).push(cb); return; }
  pending.set(asset.id, [cb]);
  queue.push({ asset });
  pump();
}
