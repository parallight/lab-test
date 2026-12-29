// 阿布的样子:复用线上数字人的动漫角色(红白锦鲤 + 宋制长褙子)。显卡画不了就退回静态立绘。
import { Girl } from './girl-rig.js';
const cast = new URL('cast/', import.meta.url).href;
export const face = { mouth: { open: 0, wide: 0, round: 0 }, emotion: '开心', listening: false, thinking: false };
let girl = null, failed = false, current = null;
export function mountFace(tick) {
  const flat = () => { const d = document.createElement('div'); d.className = 'flat'; d.setAttribute('role', 'img'); d.setAttribute('aria-label', '阿布'); for (const n of ['back', 'body', 'head']) { const i = new Image(); i.src = cast + n + '.webp'; i.alt = ''; d.append(i); } return d; };
  if (failed) return flat();
  const canvas = document.createElement('canvas'); canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', '阿布'); current = canvas;
  const ctx = canvas.getContext('2d');
  try { girl ||= new Girl(cast); girl.koi = 1; } catch { failed = true; return flat(); }
  const s = { ...face, working: false, code: '', t: 0, dt: 0, w: 1, h: 1 }; let last = performance.now();
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const loop = (now) => {
    if (current !== canvas) return;
    if (canvas.isConnected) {
      tick?.();
      const d = Math.min(2, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * d) || canvas.height !== Math.round(h * d)) { canvas.width = Math.round(w * d); canvas.height = Math.round(h * d); }
      s.dt = Math.max(0, Math.min(0.05, (now - last) / 1000)); if (!still) s.t += s.dt; last = now;
      Object.assign(s, face, { w, h });
      if (w > 2 && h > 2) { ctx.setTransform(d, 0, 0, d, 0, 0); ctx.clearRect(0, 0, w, h); try { girl.draw(ctx, s, { rimColor: '#ffe6cf', fang: true, outfit: '' }); } catch { failed = true; canvas.replaceWith(flat()); return; } }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return canvas;
}
