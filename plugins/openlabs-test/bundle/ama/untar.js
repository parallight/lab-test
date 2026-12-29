'use strict';
/** 读课程压缩包（.tar.gz）。只收普通文件；带 ..、绝对路径、点开头的凭据文件、符号链接的一律不要 */
const zlib = require('zlib');
const MAX = 60 * 1024 * 1024;
const cstr = (b) => { const i = b.indexOf(0); return b.toString('utf8', 0, i < 0 ? b.length : i); };
function safeRel(name) {
  const rel = name.split('/').slice(1).join('/'); // 去掉最外层的仓库名
  if (!rel || rel.endsWith('/') || /[\\:\u0000-\u001f]/.test(rel) || rel.startsWith('/')) return '';
  const parts = rel.split('/'); if (parts.some((p) => !p || p === '.' || p === '..' || p === '.git' || /^\.env(?!\.example$)/.test(p) || /[. ]$/.test(p))) return '';
  return rel;
}
function extractCourse(gz) {
  const buf = zlib.gunzipSync(gz, { maxOutputLength: MAX }), out = new Map(); let i = 0, long = '';
  while (i + 512 <= buf.length) {
    const h = buf.subarray(i, i + 512); if (!h[0]) break;
    const size = parseInt(cstr(h.subarray(124, 136)).trim() || '0', 8), type = String.fromCharCode(h[156] || 48), data = buf.subarray(i + 512, i + 512 + size);
    if (!Number.isFinite(size) || i + 512 + size > buf.length) throw new Error('bad tar');
    i += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { long = cstr(data); continue; }
    if (type === 'x') { let p = 0; const t = data; while (p < t.length) { const sp = t.indexOf(32, p); const n = parseInt(t.toString('utf8', p, sp), 10); if (!n) break; const kv = t.toString('utf8', sp + 1, p + n - 1); if (kv.startsWith('path=')) long = kv.slice(5); p += n; } continue; }
    if (type === 'g') continue;
    const prefix = cstr(h.subarray(345, 500)), name = long || (prefix ? prefix + '/' : '') + cstr(h.subarray(0, 100)); long = '';
    if (type !== '0') continue; const rel = safeRel(name); if (rel) out.set(rel, Buffer.from(data));
  }
  return out;
}
module.exports = { extractCourse, safeRel };
