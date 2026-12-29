'use strict';
/**
 * 课堂自己更新自己：网页、动画、声音都放在学员电脑上，联网只为对话、交作业和取更新。
 * 清单在 <站点>/lab/ama-app/manifest.json：{ format:1, version, files:{ 相对路径:{ sha256, size } } }，文件按内容放在 /lab/ama-app/f/<sha256>。
 * 只下载变了的文件；每个都核对 SHA-256，全对才换。上一版留着，新版起不来就退回去。课程文件、学员的代码和记忆不归这里管。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
const writeJson = (f, o) => { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(o), { mode: 0o600 }); fs.renameSync(t, f); };
const REL = /^(?:[a-z0-9_-]+\/){0,3}[a-z0-9_-]+(?:\.[a-z0-9]+){1,2}$/, HEX = /^[0-9a-f]{64}$/, VERSION = /^[0-9a-f]{12}$/;
const MAX_FILE = 20e6, MAX_ALL = 120e6;

/** 版本号 = 全部文件的内容指纹。出包脚本和这里用同一个算法 */
const versionOf = (files) => sha(Object.keys(files).sort().map((k) => `${k} ${files[k].sha256}\n`).join('')).slice(0, 12);
function listFiles(root, rel = '') { const out = []; for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) { const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) { if (!/^(?:tests|node_modules)$/.test(e.name)) out.push(...listFiles(root, r)); } else if (e.isFile() && r !== 'dev.js' && !r.endsWith('.d.ts') && r !== 'manifest.json') out.push(r); } return out.sort(); }
function manifestOf(root) { const files = {}; for (const r of listFiles(root)) { const b = fs.readFileSync(path.join(root, r)); files[r] = { sha256: sha(b), size: b.length }; } return { format: 1, version: versionOf(files), files }; }
function checkManifest(m) {
  if (!m || m.format !== 1 || !m.files || typeof m.files !== 'object' || !VERSION.test(m.version)) return null;
  let all = 0; const files = {}; for (const [k, f] of Object.entries(m.files)) { if (!REL.test(k) || !f || !HEX.test(f.sha256) || !Number.isInteger(f.size) || f.size < 0 || f.size > MAX_FILE) return null; all += f.size; files[k] = { sha256: f.sha256, size: f.size }; }
  return all <= MAX_ALL && files['main.js'] && files['web/index.html'] && versionOf(files) === m.version ? { version: m.version, files } : null;
}

/** 启动时用哪一份：下载好的那版；它上次没起来就用上一版，再不行用插件自带的 */
function pick(appDir, bundled) {
  const s = readJson(path.join(appDir, 'state.json')) || {}, bad = new Set(s.bad || []); if (s.trying) bad.add(s.trying);
  // 插件自带的换过了：可能比下载过的新，先用它；和站点不一样的话，更新会再换回来
  if (s.bundled === bundled.version) for (const v of [s.current, s.previous]) if (VERSION.test(v || '') && !bad.has(v) && fs.existsSync(path.join(appDir, v, 'main.js'))) return { version: v, root: path.join(appDir, v), bad: [...bad] };
  return { ...bundled, bad: [...bad] };
}
const mark = (appDir, o) => { fs.mkdirSync(appDir, { recursive: true, mode: 0o700 }); const f = path.join(appDir, 'state.json'); writeJson(f, { ...(readJson(f) || {}), ...o }); };

/** 有新版就下载好，返回版本号；没有就返回空。不切换，切换由课堂挑时间 */
async function fetchUpdate({ site, appDir, running, root, get = fetch, log = () => {} }) {
  const base = site + '/lab/ama-app/', r = await get(base + 'manifest.json', { signal: AbortSignal.timeout(20000), redirect: 'error', cache: 'no-store' }); if (!r.ok) return '';
  const m = checkManifest(await r.json()); if (!m) { log('update: bad manifest'); return ''; }
  const s = readJson(path.join(appDir, 'state.json')) || {}; if (m.version === running || (s.bad || []).includes(m.version)) return '';
  const dest = path.join(appDir, m.version), tmp = dest + '.part'; if (fs.existsSync(path.join(dest, 'main.js'))) return m.version;
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 }); let got = 0;
  for (const [rel, f] of Object.entries(m.files)) {
    const to = path.join(tmp, ...rel.split('/')), same = (p) => { try { const b = fs.readFileSync(p); return b.length === f.size && sha(b) === f.sha256 ? b : null; } catch (_) { return null; } };
    if (same(to)) continue; let b = same(path.join(root, ...rel.split('/'))); // 断过的接着下；没变的从现在这版拷
    if (!b) { const x = await get(base + 'f/' + f.sha256, { signal: AbortSignal.timeout(120000), redirect: 'error' }); if (!x.ok) throw new Error('update file ' + x.status); b = Buffer.from(await x.arrayBuffer()); if (b.length !== f.size || sha(b) !== f.sha256) throw new Error('update file does not match: ' + rel); got++; }
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, b);
  }
  fs.rmSync(dest, { recursive: true, force: true }); fs.renameSync(tmp, dest); log(`update: ${m.version} ready, ${got} files downloaded`); return m.version;
}
/** 换成新版（下次启动用），只留上一版 */
function use(appDir, version, running, bundled) {
  mark(appDir, { current: version, previous: running, bundled });
  for (const e of fs.readdirSync(appDir)) if ((VERSION.test(e) && e !== version && e !== running) || (e.endsWith('.part') && !e.startsWith(version))) fs.rmSync(path.join(appDir, e), { recursive: true, force: true });
}
module.exports = { versionOf, manifestOf, checkManifest, pick, mark, fetchUpdate, use };
