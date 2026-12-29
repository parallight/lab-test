'use strict';
/**
 * 学员的代码跟着账号走：这台电脑和网页（我们的沙箱）用同一份。
 * 存在学员自己的私有仓库 git.openlabs.live/<本人>/openlabs-agent-camp 的 ama-work 分支、work/ 目录下，每次都是一个提交，旧的都还在。
 * 只管学员写的、改过的文件；课程自带没动过的、.gitignore 里的（密钥、资料、模型）不传。
 * 两边都改了同一个文件：这边的留在原处，那边的另存一份 xx.other.py，再告诉学员。不悄悄盖掉任何一份，也不替学员删文件。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BRANCH = 'ama-work', DIR = 'work/';
const MAX_FILE = 500000, MAX_FILES = 300, MAX_ALL = 8e6;
const blobSha = (b) => crypto.createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
/** 能同步的文件名：没有以点开头的一段，没有 ..，没有控制字符和反斜杠 */
const okPath = (rel) => typeof rel === 'string' && rel.length < 200 && !/[\u0000-\u001f\u007f\\:*?"<>|]/.test(rel) && rel.split('/').every((s) => s && !s.startsWith('.') && !/[. ]$/.test(s)) && !/(?:^|\/)(?:node_modules|__pycache__|venv)\//.test(rel);

/** .gitignore 里用到的几种写法：整个路径、目录/、*、! 放回来 */
function ignores(text) {
  const rules = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const not = l.startsWith('!'), p = (not ? l.slice(1) : l).replace(/^\//, ''), dir = p.endsWith('/'), body = p.replace(/\/$/, ''), deep = !body.includes('/');
    return { not, re: new RegExp((deep ? '(?:^|/)' : '^') + body.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + (dir ? '/' : '(?:/|$)')) };
  });
  return (rel) => rules.reduce((on, r) => (r.re.test(rel) ? !r.not : on), false);
}
/** 实验记录是一条条加的：两边都跑过就合在一起，不算冲突 */
function mergeRuns(a, b) {
  try {
    const x = JSON.parse(a), y = JSON.parse(b), out = {}; if (![x, y].every((o) => o && typeof o === 'object' && !Array.isArray(o))) return null;
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { if (!(k in x) || !(k in y)) out[k] = k in x ? x[k] : y[k]; else if (Array.isArray(x[k]) && Array.isArray(y[k])) { const seen = new Set(); out[k] = [...y[k], ...x[k]].filter((r) => { const s = JSON.stringify(r); return !seen.has(s) && seen.add(s); }); } else if (JSON.stringify(x[k]) === JSON.stringify(y[k])) out[k] = x[k]; else return null; }
    return Buffer.from(JSON.stringify(out, null, 2) + '\n');
  } catch (_) { return null; }
}

/**
 * root：课程文件夹；file：记「上次同步到哪」的文件；owned(rel)：课程自带、不归学员的；
 * course()：{ 相对路径: 课程原样的 sha256 }；git(method, path, body) → { status, j }，已经带好仓库地址和学员自己的令牌。
 */
function makeWork({ root, file, owned, course, git, who, log = () => {} }) {
  const read = () => { let s = null; try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {} return s && s.root === root && s.base && typeof s.base === 'object' ? s : { root, who: who(), base: {}, both: [] }; };
  const write = (s) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file + '.tmp', JSON.stringify(s), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); };
  const full = (rel) => path.join(root, ...rel.split('/'));
  /** 路上不能有符号链接：别处来的文件只能落在课程文件夹里 */
  const inside = (rel) => { let p = root; for (const s of rel.split('/').slice(0, -1)) { p = path.join(p, s); try { if (!fs.lstatSync(p).isDirectory()) return false; } catch (_) { return true; } } try { return fs.lstatSync(full(rel)).isFile(); } catch (_) { return true; } };
  const bytes = (rel) => { try { return inside(rel) ? fs.readFileSync(full(rel)) : null; } catch (_) { return null; } };
  function scan(base) {
    const skip = ignores((() => { try { return fs.readFileSync(path.join(root, '.gitignore'), 'utf8'); } catch (_) { return ''; } })()), orig = course(), out = new Map(); let all = 0, over = 0;
    const walk = (dir) => { let es = []; try { es = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch (_) { return; }
      for (const e of es) { const rel = dir ? dir + '/' + e.name : e.name; if (!okPath(rel) || skip(rel + (e.isDirectory() ? '/' : '')) || owned(rel + (e.isDirectory() ? '/' : ''))) continue;
        if (e.isDirectory()) { walk(rel); continue; } if (!e.isFile()) continue;
        let b; try { if (fs.statSync(full(rel)).size > MAX_FILE) { over++; continue; } b = fs.readFileSync(full(rel)); } catch (_) { continue; }
        if (!(rel in base) && orig[rel] === sha256(b)) continue; // 课程原样，没动过
        if (out.size >= MAX_FILES || all + b.length > MAX_ALL) { over++; continue; } all += b.length; out.set(rel, b); } };
    walk(''); if (over) log(`work: ${over} files too big to sync`); return { files: out, skip, orig, over };
  }
  async function tree() {
    // 先问分支在不在：还没有这个分支时，Forgejo 的 git/trees 回的是 400，不是 404
    const has = await git('GET', `/branches/${BRANCH}`); if (has.status === 404) return null; if (has.status !== 200) throw new Error('branch ' + has.status);
    const out = new Map(); for (let page = 1; page <= 20; page++) {
      const r = await git('GET', `/git/trees/${BRANCH}?recursive=1&per_page=1000&page=${page}`); if (r.status === 404) return null; if (r.status !== 200) throw new Error('tree ' + r.status);
      const t = r.j.tree || []; for (const e of t) if (e.type === 'blob' && e.path.startsWith(DIR)) out.set(e.path.slice(DIR.length), e.sha); if (!r.j.truncated || !t.length) break;
    } return out;
  }
  async function blob(s) { const r = await git('GET', '/git/blobs/' + s); if (r.status !== 200) throw new Error('blob ' + r.status); const b = Buffer.from(String(r.j.content || ''), 'base64'); if (blobSha(b) !== s) throw new Error('blob does not match'); return b; }
  const put = (rel, b) => { if (!inside(rel)) return false; fs.mkdirSync(path.dirname(full(rel)), { recursive: true }); const t = full(rel) + '.part'; fs.writeFileSync(t, b); fs.renameSync(t, full(rel)); return true; };
  const spare = (rel, b) => { const m = /^(.*?)(\.[^./]+)?$/.exec(rel); for (let i = 1; i < 50; i++) { const c = `${m[1]}.other${i > 1 ? i : ''}${m[2] || ''}`, had = bytes(c); if (!had || had.equals(b)) return c; } return null; };

  async function once() {
    const s = read(); if (s.who !== who()) return { stop: 'other', got: [], both: [] }; // 这个文件夹是另一个账号的：两个人的东西不混在一起
    const remote = (await tree()), far = remote || new Map(), { files, skip, orig, over } = scan(s.base), up = [], got = [];
    for (const rel of new Set([...files.keys(), ...far.keys()])) {
      const r = far.get(rel), b = s.base[rel]; if (r && (!okPath(rel) || skip(rel) || owned(rel))) continue;
      let mine = files.get(rel); const l = mine && blobSha(mine);
      if (l && l === r) { s.base[rel] = r; continue; }
      if (r && (!l || (l === b && r !== b))) { // 这边没有，或者没动过：用那边的
        const data = await blob(r), now = bytes(rel); if (data.length > MAX_FILE) continue;
        if (now && (l ? blobSha(now) !== l : orig[rel] !== sha256(now))) continue; // 就在这一会儿学员又改了：下一轮再说
        if (put(rel, data)) { s.base[rel] = r; got.push(rel); } continue;
      }
      if (r && r !== b) { // 两边都改了
        const data = await blob(r), one = /(?:^|\/)results\.json$/.test(rel) ? mergeRuns(mine.toString(), data.toString()) : null, now = bytes(rel); if (!now || blobSha(now) !== l) continue;
        if (one) { if (!put(rel, one)) continue; mine = one; got.push(rel); }
        else { const c = spare(rel, data); if (!c || !put(c, data)) continue; s.both = [...(s.both || []).filter((x) => x.file !== rel), { file: rel, copy: c, at: new Date().toISOString() }].slice(-5); got.push(c); up.push({ rel: c, b: data, sha: far.get(c) }); }
      }
      up.push({ rel, b: mine, sha: r });
    }
    write(s); // 先记下拿到的：下面传不上去，也不会把刚拿的当成学员改的
    const send = [...new Map(up.map((x) => [x.rel, x])).values()].filter((x) => blobSha(x.b) !== x.sha);
    if (send.length) {
      const r = await git('POST', '/contents', { branch: remote ? BRANCH : 'main', ...(remote ? {} : { new_branch: BRANCH }), message: `阿布的课堂：${send.length === 1 ? send[0].rel : send.length + ' 个文件'}`, files: send.map((x) => ({ operation: x.sha ? 'update' : 'create', path: DIR + x.rel, content: x.b.toString('base64'), ...(x.sha ? { sha: x.sha } : {}) })) });
      if (![200, 201].includes(r.status)) return { retry: [404, 409, 422].includes(r.status), status: r.status, got, both: s.both || [] };
      for (const x of send) s.base[x.rel] = blobSha(x.b); write(s);
    }
    return { ok: true, sent: send.length, over, got, both: s.both || [] };
  }
  let running = null;
  /** 同步一次。另一边正好也在存就重来，最多三次 */
  async function sync() {
    if (running) return running;
    running = (async () => { const got = new Set(); let r; for (let i = 0; i < 3; i++) { r = await once(); r.got.forEach((f) => got.add(f)); if (!r.retry) break; } if (!r.ok && !r.stop) throw new Error('push ' + r.status); return { ...r, got: [...got] }; })().finally(() => { running = null; });
    return running;
  }
  return { sync, both: () => read().both || [], seen: () => { const s = read(); s.both = []; write(s); }, any: () => Object.keys(read().base).length > 0 };
}
module.exports = { makeWork, blobSha, ignores, mergeRuns, okPath, BRANCH, DIR };
