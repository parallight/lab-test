// 网页和课堂之间的线。同一份网页两处用:学员电脑上(127.0.0.1,直接连)、OpenLabs 网站上(经网站转到他自己的沙箱)。
// 在线时沙箱闲着会休眠:请求碰到「没醒」就先叫醒再来一次;人走开就不再叫,回来碰一下屏幕就醒。
const API = document.documentElement.dataset.api || '';
export const online = !!API;
export const asset = (p) => new URL(p, import.meta.url).href;
export const pageUrl = (name) => (online ? API + '/page/' : '/page/') + name;
const url = (p) => (online ? API + '/c/' : '/api/') + p;
export const LOST = online ? '没连上课堂。看看网络，再试一次。' : '没连上课堂。回到你的代码助手，说一声「开始上课」。';

/** 叫醒时的样子交给页面画:{ step, text } 或 null(醒了) */
let onWake = () => {}, waking = null, awake = !online, stopped = false;
export const watchWake = (f) => { onWake = f; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const shown = (msg, more) => Object.assign(new Error(msg), more);
async function open1() {
  const from = Date.now(); let miss = 0;
  for (;;) {
    let r = null, j = {}; try { r = await fetch(API + '/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); j = await r.json(); } catch (_) {}
    if (r && r.status === 401) { stopped = true; location.href = j.url || '/login'; throw shown('要先登录'); }
    if (r && r.status === 403) { stopped = true; throw shown(j.error || '这个账号还上不了课。', { member: false }); }
    if (r && r.ok && j.ready) { awake = true; onWake(null); return; }
    if (!r || !r.ok) { if (++miss >= 5) throw shown(j.error || LOST); }
    if (Date.now() - from > 240000) throw shown('课堂这次没打开。过一会儿再试一次。');
    onWake({ text: j.text || '正在打开你的课堂…' }); await sleep(r && r.ok ? 1500 : 3000);
  }
}
export const wake = () => (waking ||= open1().finally(() => { waking = null; }));

let rejoin = () => {}; // 课堂睡过一觉，原来那条推送的线就废了，可是浏览器不一定知道：叫醒以后换一条新的
/** 课堂的请求。没醒的那次根本没有到课堂,叫醒以后重来一次是安全的 */
export async function call(path, { body, type = 'application/json' } = {}) {
  const o = body === undefined ? {} : { method: 'POST', headers: { 'content-type': type, 'x-ama': '1' }, body: type === 'application/json' ? JSON.stringify(body || {}) : body };
  if (!awake) await wake();
  const r = await fetch(url(path), o); if (!online || (r.status !== 503 && r.status !== 401)) return r;
  if (r.status === 503 && !(await r.clone().json().catch(() => ({}))).asleep) return r;
  awake = false; await wake(); rejoin(); return fetch(url(path), o);
}
export async function post(path, body) {
  let r; try { r = await call(path, { body: body || {} }); } catch (e) { throw new Error(e instanceof TypeError ? LOST : e.message); }
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || LOST); return j;
}

/** 课堂推过来的变化。在线时网站那一侧几分钟会断一次,自己接上 */
export function listen(on) {
  let es = null, quiet = false, timer = null, tries = 0, heard = 0;
  const open = () => {
    clearTimeout(timer); if (quiet) return; if (es) es.close(); es = new EventSource(url('events')); const mine = es; heard = Date.now();
    es.onopen = () => { tries = 0; heard = Date.now(); on.up(); }; es.addEventListener('hi', () => { heard = Date.now(); }); es.onmessage = (e) => { heard = Date.now(); on.state(JSON.parse(e.data)); }; es.addEventListener('live', (e) => on.live(JSON.parse(e.data)));
    es.onerror = () => { if (mine !== es || quiet) return; if (!online) return on.down(() => es.readyState !== 1); if (es.readyState !== 2) return; es.close(); if (++tries > 2) on.down(() => true); if (!stopped) timer = setTimeout(() => { if (quiet) return; awake = false; wake().then(open, () => { timer = setTimeout(open, 20000); }); }, Math.min(8000, 500 * tries)); };
  };
  open(); if (!online) return; rejoin = open;
  // 用着的时候每 4 分钟说一声「还在」;12 分钟没动、或者切走 5 分钟,就让它歇着(省钱,东西都存着)
  let used = Date.now(), hiddenAt = 0, beatAt = Date.now(); const REST = 12 * 60000, HIDE = 5 * 60000;
  const rest = () => { if (quiet) return; quiet = true; clearTimeout(timer); es.close(); on.rest(true); };
  const back = () => { used = Date.now(); if (!quiet || document.hidden || stopped) return; quiet = false; awake = false; wake().then(() => { on.rest(false); open(); }, (e) => { quiet = true; on.rest(true, e.message); }); };
  for (const k of ['pointerdown', 'keydown', 'touchstart']) addEventListener(k, back, { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => { hiddenAt = document.hidden ? Date.now() : 0; if (!document.hidden) back(); });
  setInterval(() => {
    if (on.busy()) used = Date.now(); const t = Date.now(); if (t - used > REST || (hiddenAt && t - hiddenAt > HIDE && !on.busy())) return rest();
    if (!quiet && !waking && t - heard > 50000) { heard = t; open(); } // 课堂每 20 秒打一声招呼，太久没声音就是线断了
    if (!quiet && t - beatAt > 4 * 60000) { beatAt = t; fetch(API + '/beat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {}); }
  }, 15000);
}
/** 学员自己开的网页(serve):沙箱里的 127.0.0.1 他打不开,换成一个有时限的地址 */
export async function viewUrl(u) { if (!online) return u; const r = await fetch(API + '/view', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), j = await r.json().catch(() => ({})); if (!r.ok || !j.url) throw new Error(j.error || LOST); const a = new URL(u), b = new URL(j.url); b.pathname = a.pathname; for (const [k, v] of a.searchParams) b.searchParams.set(k, v); return b.href; }
