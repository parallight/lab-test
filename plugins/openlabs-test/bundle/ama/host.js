'use strict';
/**
 * 课堂服务要用到的「外面的事」：登录、名单、课程文件、Python、交作业、记忆同步、声音、模型。
 * 只用 Node 自带的模块。令牌、模型 key 只存在 ~/.parallight/ama/<站点>/（0600），不进网页、不进日志、不进工具结果。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const crypto = require('crypto');
const { extractCourse } = require('./untar');
const { ensurePython, findPython } = require('./python');
const { makeWork } = require('./work');

const SITES = ['https://openlabs.live', 'https://test.openlabs.live'];
const COURSE = 'openlabs-agent-camp';
const WIN = process.platform === 'win32';
const b64 = (b) => b.toString('base64url');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const shown = (msg, status = 502) => Object.assign(new Error(msg), { shown: true, status });
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
function writePrivate(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`; fs.writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' }); fs.renameSync(tmp, file); }
/** 课程自带、学员不会改的文件：更新时总是换新。其余的只在学员没改过时才换 */
const courseOwned = (rel) => /^(?:camp|grader|ama|mentor|intro)\/|(?:^|\/)(?:tests|video)\/|(?:^|\/)(?:homework|README)\.md$|rubric\.json$|^(?:AGENTS|CLAUDE)\.md$|^course\.json$/.test(rel);
/** 学员是高顿的正式学员，登录走高顿站：浅色中文的登录页，也认发给他们的初始密码。两边是同一个账号库 */
const LOGIN = { 'https://openlabs.live': 'https://gd.openlabs.live', 'https://test.openlabs.live': 'https://test-gd.openlabs.live' };
const siteOf = (base, dev) => { const s = String(base || '').replace(/\/+$/, ''); return SITES.includes(s) || (dev && /^http:\/\/127\.0\.0\.1:\d+$/.test(s)) ? s : SITES[0]; };

function makeHost({ site, home = os.homedir(), log = () => {}, env = process.env, folder, dev = env.AMA_DEV === '1', online = false }) {
  const dir = path.join(home, '.parallight', 'ama', new URL(site).host.replace(/[^a-z0-9.-]/gi, '_'));
  const root = folder || path.join(home, 'OpenLabs', COURSE), api = site + '/lab/api';
  const accountFile = path.join(dir, 'account.json'), ownFile = path.join(dir, 'model.json'), manifestFile = path.join(dir, 'course-files.json');
  let account = null, pending = null, setup = { step: 'start', error: '' }, python = '', config = null, gateway = null, subs = {}, polling = new Set(), changed = () => {}, moved = () => {}, preparing = null, adopt = () => {};
  const load = () => { const a = readJson(accountFile); account = a && typeof a.token === 'string' && a.site === site && Date.parse(a.expiresAt) > Date.now() ? a : null; };
  load();
  const learner = () => (account ? sha('ama:' + account.email).slice(0, 24) : 'nobody');
  const set = (step, extra) => { setup = { step, error: '', ...extra }; changed(); };

  async function call(p, { method = 'GET', body, raw, timeout = 30000, type, auth = true } = {}) {
    const headers = { ...(auth && account ? { authorization: 'Bearer ' + account.token } : {}), ...(type || body !== undefined ? { 'content-type': type || 'application/json' } : {}) };
    let r; try { r = await fetch(api + p, { method, headers, body: body === undefined ? undefined : type ? body : JSON.stringify(body), signal: AbortSignal.timeout(timeout), redirect: 'error' }); } catch (e) { throw shown('连不上 OpenLabs，检查一下网络再试。'); }
    if (r.status === 401 && auth) { account = null; fs.rmSync(accountFile, { force: true }); set('signin', { error: '登录过期了，重新登录一次就好。' }); throw shown('登录过期了，重新登录一次就好。', 401); }
    if (raw) return r;
    const j = await r.json().catch(() => null); return { status: r.status, ok: r.ok && !!j && j.ok !== false, j: j || {} };
  }

  /* ---------- 登录：浏览器去 OpenLabs 登录，带着一次性码回到这台电脑（PKCE，码离开这里的 verifier 没用） ---------- */
  function loginUrl(port) {
    const verifier = b64(crypto.randomBytes(32)), state = b64(crypto.randomBytes(18)); pending = { verifier, state, at: Date.now() };
    return `${LOGIN[site] ? LOGIN[site] : site + '/lab'}/alms/connect?${new URLSearchParams({ c: b64(crypto.createHash('sha256').update(verifier).digest()), s: state, r: 'local-' + port })}`;
  }
  async function redeem(code, state) {
    const p = pending; if (!p || state !== p.state || Date.now() - p.at > 15 * 60000 || typeof code !== 'string') throw shown('这次登录不是从这里发起的，或者放太久了。回到课堂再点一次「登录」。', 400);
    pending = null; const r = await call('/alms/auth/token', { method: 'POST', body: { code, verifier: p.verifier }, auth: false });
    if (!r.ok || typeof r.j.token !== 'string') throw shown('登录没成功，回到课堂再点一次「登录」。', 400);
    git = null; rev = null; account = { site, token: r.j.token, email: String(r.j.email || ''), expiresAt: r.j.expiresAt }; writePrivate(accountFile, JSON.stringify(account)); gateway = null; subs = {};
    prepare();
  }
  /** VS Code 插件里已经登录过：课堂里没人登录时直接用，不替换别人。在线课堂（renew）：网页那边每次打开都换一张新令牌，只换同一个人的 */
  function useAccount(a, renew) {
    if ((account && !(renew && a && a.email === account.email)) || !a || a.site !== site || typeof a.token !== 'string' || !/^alms1\.[\w.-]{20,4000}$/.test(a.token) || typeof a.email !== 'string' || !(Date.parse(a.expiresAt) > Date.now())) return false;
    account = { site, token: a.token, email: a.email.slice(0, 200), expiresAt: a.expiresAt }; writePrivate(accountFile, JSON.stringify(account)); if (renew && setup.step === 'ready') return true; gateway = null; subs = {}; git = null; prepare(); return true;
  }
  function signOut() { account = null; gateway = null; git = null; rev = null; subs = {}; fs.rmSync(accountFile, { force: true }); set('signin'); }

  /* ---------- 课程文件：下载学员自己那份仓库的压缩包，不需要 git ---------- */
  const hasCourse = () => { const c = readJson(path.join(root, 'course.json')); return !!c && c.id === COURSE && fs.existsSync(path.join(root, 'ama', 'outline.json')); };
  /** 学员自己那份仓库的地址和令牌，只在内存里 */
  let git = null;
  async function getRepo() {
    const r = await call(`/alms/courses/${COURSE}/repo`, { method: 'POST', body: {}, timeout: 120000 });
    if (r.status === 403) throw Object.assign(shown('这门课只给正式学员。用报名时留的邮箱登录试试。', 403), { member: false });
    const m = r.ok && /^(https:\/\/)([^:@/]+):([^@/]+)@([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?$/.exec(String(r.j.cloneUrl || '')); if (!m) throw shown('课程文件这会儿拿不到，过一分钟再试。');
    const repo = `${m[1]}${m[4]}/api/v1/repos/${m[5]}/${m[6]}`, headers = { authorization: 'Basic ' + Buffer.from(decodeURIComponent(m[2]) + ':' + decodeURIComponent(m[3])).toString('base64') };
    return (git = { repo, headers });
  }
  /** later：下载好先放着，下次开课再换上 */
  async function getCourse(later) {
    const { repo, headers } = await getRepo(), url = repo + '/archive/main.tar.gz';
    let commit = ''; try { const x = await fetch(repo + '/branches/main', { headers, signal: AbortSignal.timeout(20000) }); commit = x.ok ? String((await x.json()).commit?.id || '') : ''; } catch (_) {}
    if (commit && hasCourse() && (readJson(manifestFile) || {}).commit === commit) return; // 没变，不用再下
    let buf; try { const x = await fetch(url, { headers, signal: AbortSignal.timeout(300000) }); if (!x.ok) throw new Error('HTTP ' + x.status); buf = Buffer.from(await x.arrayBuffer()); } catch (e) { log('course download: ' + (e.message || e)); throw shown('课程文件没下完，检查一下网络再试。'); }
    if (later) { extractCourse(buf); fs.writeFileSync(nextFile, buf, { mode: 0o600 }); writePrivate(nextFile + '.json', JSON.stringify({ commit })); return; }
    applyCourse(extractCourse(buf), commit);
  }
  /** files: Map<相对路径, Buffer>。学员改过的文件一律不动 */
  function applyCourse(files, commit = '') {
    const old = readJson(manifestFile) || {}, before = old.root === root && old.files ? old.files : {}, next = {}; let added = 0, updated = 0, kept = 0;
    if (!files.has('course.json')) throw shown('课程文件不完整，再试一次。');
    fs.mkdirSync(root, { recursive: true });
    for (const [rel, data] of files) {
      const full = path.join(root, ...rel.split('/')), h = sha(data); let cur = null; try { if (fs.lstatSync(full).isFile()) cur = fs.readFileSync(full); else continue; } catch (_) {}
      if (cur && sha(cur) === h) { next[rel] = h; continue; }
      if (cur && !courseOwned(rel) && before[rel] !== sha(cur)) { next[rel] = before[rel] || ''; kept++; continue; }
      fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, data); next[rel] = h; if (cur) updated++; else added++;
    }
    writePrivate(manifestFile, JSON.stringify({ root, commit, files: next })); log(`course: +${added} ~${updated} kept ${kept}`); return { added, updated, kept };
  }

  /* ---------- 学员的代码跟着账号走（work.js）：开课时先取，改了以后隔几秒存 ---------- */
  async function gitCall(method, p, body) {
    for (let i = 0; ; i++) {
      const { repo, headers } = git || (await getRepo()), r = await fetch(repo + p, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60000), redirect: 'error' });
      if (r.status === 401 && !i) { git = null; continue; } // 令牌只留最近十张，旧的会作废：换一张再来
      return { status: r.status, j: await r.json().catch(() => ({})) };
    }
  }
  const workState = { at: '', error: '', other: false }; let workTimer = null, workLast = 0;
  const work = makeWork({ root, file: path.join(dir, 'work.json'), owned: courseOwned, course: () => { const m = readJson(manifestFile) || {}; return m.root === root && m.files ? m.files : {}; }, git: gitCall, who: learner, log });
  /** 正在存的时候又来一次：等这次完了再存一遍。这中间改的，正在存的那次可能已经看过去了 */
  let syncing = null, queued = null;
  function syncWork() { if (!syncing) return (syncing = syncOnce().finally(() => { syncing = null; })); return (queued ||= syncing.then(() => { queued = null; return syncWork(); })); }
  async function syncOnce() {
    if (!account || !hasCourse() || env.AMA_NO_SYNC === '1') return []; clearTimeout(workTimer); workTimer = null; workLast = Date.now(); const was = JSON.stringify([!!workState.error, workState.other, work.both().length]);
    let got = []; try { const r = await work.sync(); got = r.got; workState.other = r.stop === 'other'; workState.error = ''; if (r.ok) workState.at = new Date().toISOString(); if (r.sent || got.length) log(`work: sent ${r.sent || 0}, got ${got.length}`); } catch (e) { log('work: ' + (e.message || e)); workState.error = '代码还没存到账号里，会自动再试。'; workSoon(60000); }
    if (got.length) moved(got); if (got.length || was !== JSON.stringify([!!workState.error, workState.other, work.both().length])) changed(); return got;
  }
  /** 改了文件：几秒后存一次，连着改也不会每下都存 */
  function workSoon(ms = 4000) { if (workTimer || !account) return; workTimer = setTimeout(() => { workTimer = null; syncWork().catch(() => {}); }, Math.max(ms, 15000 - (Date.now() - workLast))); workTimer.unref(); }
  /** 在别处已经给智能体接过模型，这边还没有 key（key 不跟着走）：用 OpenLabs 发的补上 */
  async function linkModel() { if (!llm()) try { await setLlm(); } catch (e) { log('llm: ' + e.message); } }

  /** 开着课的时候在后面做：还在不在名单上、记忆、成绩、课程有没有更新（下次开课时换上，不动正在上的这一节） */
  async function behind() {
    syncWork().catch(() => {}); /* 存代码慢一点也不挡着后面几样 */ await Promise.all([pull(), history()]); changed(); const c = await call('/alms/courses'); if (!c.ok) return;
    if (!(c.j.courses || []).some((x) => x.id === COURSE)) { fs.rmSync(memberFile, { force: true }); return set('not_member', { email: account.email }); }
    writePrivate(memberFile, JSON.stringify({ who: learner(), at: Date.now() })); await getCourse(true);
  }
  const nextFile = path.join(dir, 'course-next.tar.gz'), memberFile = path.join(dir, 'member.json');
  function applyNext() { let b; try { b = fs.readFileSync(nextFile); } catch (_) { return; } try { applyCourse(extractCourse(b), (readJson(nextFile + '.json') || {}).commit); } catch (e) { log('course next: ' + (e.message || e)); } fs.rmSync(nextFile, { force: true }); }

  /* ---------- 开课前的准备：一步步来，网页上看得到走到哪 ---------- */
  function prepare() {
    if (preparing) return preparing;
    preparing = (async () => {
      if (!account) return set('signin', { error: setup.step === 'signin' ? setup.error : '' });
      try {
        // 上过课的电脑：先用本机这份开课，不等网络；名单、课程更新、记忆在后面补
        const m = readJson(memberFile); if (m && m.who === learner() && Date.now() - m.at < 14 * 86400000 && hasCourse()) { python = await findPython(path.join(home, '.parallight', 'ama', 'python')); if (python) { applyNext(); set('ready'); behind().catch((e) => log('behind: ' + (e.message || e))); return; } }
        set('member'); const c = await call('/alms/courses');
        if (!c.ok) throw shown('连不上 OpenLabs，检查一下网络再试。');
        if (!(c.j.courses || []).some((x) => x.id === COURSE)) { fs.rmSync(memberFile, { force: true }); return set('not_member', { email: account.email }); }
        writePrivate(memberFile, JSON.stringify({ who: learner(), at: Date.now() }));
        set('course'); try { await getCourse(); } catch (e) { if (e.status === 401) return; if (!hasCourse()) throw e; log('course kept: ' + e.message); }
        if (!hasCourse()) throw shown('课程还在更新，过几分钟再试。');
        set('python'); python = await ensurePython({ dir: path.join(home, '.parallight', 'ama', 'python'), log, progress: (text) => set('python', { text }) });
        await Promise.all([pull(), history(), Promise.race([syncWork(), new Promise((r) => setTimeout(r, 30000).unref())])]);
        set('ready');
      } catch (e) { log('prepare: ' + (e.message || e)); if (account) set(setup.step, { error: e.shown ? e.message : '准备的时候出了点问题，再试一次。' }); }
    })().finally(() => { preparing = null; });
    return preparing;
  }

  /* ---------- 记忆：本机一份，服务器一份（换电脑还在） ---------- */
  let rev = null; // 手上这份是从服务器的哪一版改来的。服务器上已经是更新的一版（别处也在上课）就先合并再存
  const memFile = (k) => path.join(dir, `memory-${k}.json`);
  let pushTimer = null, unsent = null; setInterval(() => { if (unsent && account) { const [k, m] = unsent; unsent = null; save(k, m); } }, 60000).unref(); // 断网时记在本机，连上了再补
  async function pull() { try { const r = await call('/alms/tutor'); if (!r.ok) return; config = r.j.config || null; if (dev && env.AMA_START) config = { ...config, start: env.AMA_START }; rev = { who: learner(), v: typeof r.j.rev === 'string' ? r.j.rev : null }; if (r.j.memory) adopt(learner(), r.j.memory, r.j.contact); } catch (e) { log('tutor pull: ' + e.message); } }
  function save(k, m) {
    try { writePrivate(memFile(k), JSON.stringify(m)); } catch (e) { log('memory save: ' + e.message); }
    if (!account || k !== learner()) return; clearTimeout(pushTimer);
    pushTimer = setTimeout(() => push1(k, m).catch((e) => { log('tutor push: ' + e.message); unsent = [k, m]; }), 3000);
  }

  async function push1(k, m) {
    for (let i = 0; i < 4; i++) {
      if (!account || k !== learner()) return; if (!rev || rev.who !== k) { await pull(); if (!rev || rev.who !== k) { unsent = [k, m]; return; } }
      const { contact, ...memory } = m, r = await call('/alms/tutor', { method: 'PUT', timeout: 20000, body: { memory, contact: contact || {}, ...(rev.v === null ? {} : { base: rev.v }) } });
      if (r.ok) { if (typeof r.j.rev === 'string') rev = { who: k, v: r.j.rev }; return; }
      if (r.status !== 409 || typeof r.j.rev !== 'string') { log('tutor push ' + r.status); if (r.status >= 429) unsent = [k, m]; return; }
      rev = { who: k, v: r.j.rev }; adopt(k, r.j.memory, r.j.contact); // 合进 m 里，再存一次
    }
    unsent = [k, m];
  }

  async function booking(method, body) {
    const r = await call('/alms/tutor/booking', { method, body }); if (!r.ok) throw shown(r.j.message || '约课这会儿用不了，过一会儿再试。', r.status === 429 ? 429 : 502);
    const { ok, ...rest } = r.j; void ok; return rest;
  }

  /* ---------- 交作业 ---------- */
  const ownPath = () => { const p = (readJson(path.join(root, 'my-path.json')) || {}).path; return p === 'pro' || p === 'basic' ? p : ''; };
  function homeworkOf(source) {
    const c = readJson(path.join(root, 'course.json')) || {}, d = (c.days || []).find((x) => x.id === source); if (!d) return null;
    const id = ((ownPath() || c.default_path) === 'pro' && d.pro && d.pro.homework) || d.homework; return (c.homework || []).find((h) => h.id === id) || null;
  }
  function collect(h) {
    const out = []; let total = 0;
    for (const rel of [...(h.submit_files || []), h.homework_md]) {
      if (typeof rel !== 'string' || !/^[\w./*-]+$/.test(rel) || rel.split('/').some((x) => x === '..' || x.startsWith('.'))) continue;
      let names = [rel];
      if (rel.includes('*')) { const p = path.posix.dirname(rel); if (p.includes('*')) continue; const re = new RegExp('^' + path.posix.basename(rel).split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$'); try { names = fs.readdirSync(path.join(root, p)).filter((n) => re.test(n)).sort().map((n) => (p === '.' ? n : p + '/' + n)); } catch (_) { names = []; } }
      for (const n of names) { if (out.some((f) => f.path === n)) continue; let st; const full = path.join(root, n); try { st = fs.lstatSync(full); } catch (_) { continue; } if (!st.isFile() || st.size > 400000 || total + st.size > 3000000) continue; const buf = fs.readFileSync(full), text = !buf.subarray(0, 8000).includes(0); out.push({ path: n, encoding: text ? 'utf8' : 'base64', content: buf.toString(text ? 'utf8' : 'base64') }); total += st.size; }
    }
    return out;
  }
  const keep = (s) => ({ id: String(s.id || ''), status: s.status, score: typeof s.score === 'number' ? s.score : null, max: s.maxScore || 10, feedback: typeof s.feedback === 'string' ? s.feedback.slice(0, 6000) : '', at: String(s.created_at || s.createdAt || '') });
  async function history() { try { const r = await call('/alms/submissions?course=' + COURSE); if (r.ok) for (const s of [...(r.j.submissions || [])].reverse()) { subs[s.homework] = keep(s); if (s.status === 'grading' && Date.now() - Date.parse(s.created_at || s.createdAt || 0) < 1800000) poll(s.homework, s.id); } } catch (e) { log('history: ' + e.message); } }
  async function poll(hw, id) {
    if (polling.has(id)) return; polling.add(id);
    for (let i = 0; i < 320; i++) { await new Promise((r) => setTimeout(r, i < 10 ? 2000 : 5000)); if (!account || (subs[hw] && subs[hw].id !== id)) break; try { const r = await call('/alms/submissions/' + encodeURIComponent(id)); if (r.ok && r.j.submission) { subs[hw] = keep(r.j.submission); changed(); if (r.j.submission.status !== 'grading') break; } } catch (e) { if (e.status === 401) break; } }
    polling.delete(id);
  }
  async function submit(source) {
    const h = homeworkOf(source); if (!h) throw shown('没找到这一节的作业。', 404);
    const files = collect(h); if (!files.length) throw shown('这一节还没有可以交的东西，先把实验做了。', 400);
    const t = path.join(h.dir, 'tests'); let tests = { status: 'none', output: '' };
    if (fs.existsSync(path.join(root, t))) { const r = await py(['-m', 'pytest', '-q', '--maxfail=20', '-p', 'no:cacheprovider', t], 180000); if (!/No module named pytest/.test(r.out) && r.code !== 5) tests = { status: r.ok ? 'passed' : 'failed', output: r.out.slice(-20000) }; }
    const r = await call('/alms/submissions', { method: 'POST', timeout: 120000, body: { course: COURSE, homework: h.id, title: h.title || '', files, tests, ...(h.project ? { project: h.project } : {}) } });
    if (!r.ok) throw shown(r.j.message || (r.status === 429 ? '一小时内交得太多了，歇一会儿再交。' : '作业没交上去，过一会儿再试。'), 400);
    subs[h.id] = keep(r.j.submission); poll(h.id, r.j.submission.id); changed(); return {};
  }

  const cleanEnv = () => { const e = { ...env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1' }; for (const k of Object.keys(e)) if (/^(ANTHROPIC|CLAUDE|ELECTRON_|AMA_)/.test(k)) delete e[k]; return e; }; // 学员的脚本用不到这些，也不该看到
  /** 会一直等人说话的程序（input()）：输出一段段送出去，再把学员打的字送进去。半小时自动停 */
  function talk(args, out, end) {
    const c = cp.spawn(python || (WIN ? 'python' : 'python3'), ['-u', ...args], { cwd: root, windowsHide: true, env: cleanEnv() }); const clock = setTimeout(() => c.kill(), 1800000); let over = false;
    for (const s of [c.stdout, c.stderr]) { s.setEncoding('utf8'); s.on('data', out); } c.stdin.on('error', () => {});
    const done = (code) => { if (over) return; over = true; clearTimeout(clock); end(code); }; c.on('error', () => done(-1)); c.on('close', done);
    return { write: (t) => c.stdin.write(t + '\n'), kill: () => c.kill() };
  }
  /** 在线课堂没有学员自己的代码助手：把话交给同一台沙箱里的 Claude Code，走学员自己的模型额度。more：接着上一句说 */
  async function agent(text, more, out, end) {
    const m = await model(); if (!m) throw shown('模型这会儿连不上，过一会儿再试。', 503);
    const bin = [env.AMA_CLAUDE, path.join(home, '.local', 'bin', 'claude'), ...String(env.PATH || '').split(':').map((d) => path.join(d, 'claude'))].find((f) => f && path.isAbsolute(f) && fs.existsSync(f)); if (!bin) throw shown('代码助手还没准备好，过一分钟再试。', 503);
    const c = cp.spawn(bin, ['-p', ...(more ? ['--continue'] : []), '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions'], { cwd: root, env: { ...cleanEnv(), IS_SANDBOX: '1', ANTHROPIC_BASE_URL: m.baseUrl, ANTHROPIC_AUTH_TOKEN: m.token, ANTHROPIC_MODEL: m.model, ANTHROPIC_DEFAULT_HAIKU_MODEL: m.model, ANTHROPIC_DEFAULT_SONNET_MODEL: m.model, ANTHROPIC_DEFAULT_OPUS_MODEL: m.model, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' } });
    const clock = setTimeout(() => c.kill(), 900000); let buf = '', over = false, said = false, err = '';
    const act = (t) => { const i = t.input || {}, f = String(i.file_path || i.path || '').split('/').slice(-2).join('/'); return { Read: '在看 ' + f, Edit: '在改 ' + f, MultiEdit: '在改 ' + f, Write: '在写 ' + f, Bash: '在运行 ' + String(i.command || '').split('\n')[0].slice(0, 80) }[t.name] || ''; };
    c.stdout.setEncoding('utf8'); c.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let j; try { j = JSON.parse(l); } catch (_) { continue; } if (j.type === 'assistant') for (const x of (j.message && j.message.content) || []) { if (x.type === 'text' && x.text.trim()) { said = true; out(x.text.trim().replace(/\*\*/g, '') + '\n\n'); } else if (x.type === 'tool_use' && act(x)) out('· ' + act(x) + '\n'); } else if (j.type === 'result' && j.is_error) err = String(j.result || j.subtype || ''); } });
    c.stderr.setEncoding('utf8'); c.stderr.on('data', (d) => { err = (err + d).slice(-500); }); c.stdin.on('error', () => {}); c.stdin.end(text);
    const done = (code) => { if (over) return; over = true; clearTimeout(clock); if (code || !said) { log('agent ' + code + ' ' + err.slice(0, 300)); out('（这次没做完，再发一次试试。）\n'); } end(code === 0 && said ? 0 : 1); }; c.on('error', () => done(-1)); c.on('close', done);
    return { write: () => {}, kill: () => c.kill() };
  }
  /** 智能体要用的模型写在课程文件夹的 .env 里（LLM_ 三行），别的行不动 */
  function llm() { try { return /^\s*LLM_API_KEY\s*=\s*\S/m.test(fs.readFileSync(path.join(root, '.env'), 'utf8')) ? 'set' : ''; } catch (_) { return ''; } }
  /** 学员自己的几把钥匙（飞书、邮箱）也写进 .env。读的时候只说有没有，不给值 */
  const envFile = path.join(root, '.env'), envText = () => { try { return fs.readFileSync(envFile, 'utf8').replace(/^\ufeff/, ''); } catch (_) { return ''; } };
  const envSet = (names) => { const t = names.length ? envText() : ''; return Object.fromEntries(names.map((n) => [n, new RegExp(`^[ \\t]*${n}[ \\t]*=[ \\t]*\\S`, 'm').test(t)])); };
  function setEnv(values) {
    const names = Object.keys(values); if (names.some((n) => !/^[A-Z][A-Z0-9_]+$/.test(n) || /[\r\n]/.test(values[n]))) throw shown('这一项里不能有换行。', 400);
    const keep = envText().split(/\r?\n/).filter((l) => !names.some((n) => new RegExp(`^\\s*${n}\\s*=`).test(l))).join('\n').replace(/\n+$/, '');
    fs.writeFileSync(envFile, `${keep ? keep + '\n' : ''}${names.map((n) => `${n}=${values[n]}\n`).join('')}`, { mode: 0o600 });
  }
  async function setLlm(o) {
    let v = o; if (!o) { gateway = null; const m = own() ? null : await model(); if (!m || m.own) throw shown('OpenLabs 的模型额度这会儿拿不到，过一会儿再试，或者填自己的。'); v = { baseUrl: m.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1', key: m.token, model: m.model }; }
    if (!(/^https:\/\/[^\s]+$/.test(v.baseUrl) || (dev && /^http:\/\/127\.0\.0\.1:\d+\//.test(v.baseUrl))) || !v.key || !v.model || /[\r\n]/.test(v.key + v.model)) throw shown('地址、key 和模型名三样都要填，地址以 https:// 开头。', 400);
    const f = path.join(root, '.env'); let old = ''; try { old = fs.readFileSync(f, 'utf8').replace(/^\ufeff/, ''); } catch (_) {}
    const keep = old.split(/\r?\n/).filter((l) => !/^\s*LLM_(?:BASE_URL|MODEL|API_KEY)\s*=/.test(l)).join('\n').replace(/\n+$/, '');
    fs.writeFileSync(f, `${keep ? keep + '\n' : ''}LLM_BASE_URL=${v.baseUrl}\nLLM_MODEL=${v.model}\nLLM_API_KEY=${v.key}\n`, { mode: 0o600 });
  }
  function py(args, timeout = 120000) {
    const childEnv = cleanEnv();
    return new Promise((ok) => cp.execFile(python || (WIN ? 'python' : 'python3'), args, { cwd: root, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: childEnv }, (e, o, se) => ok({ ok: !e, code: e ? e.code : 0, out: (String(o || '') + (se ? '\n' + se : '') + (e && e.killed ? '\n（跑了太久，已经停掉了）' : '')).trim(), stdout: String(o || '') })));
  }

  /* ---------- 模型：默认 OpenLabs 发给学员的，也可以换成自己的 ---------- */
  const own = () => { const m = readJson(ownFile); return m && m.baseUrl && m.token && m.model ? m : null; };
  function claudeEnv() { const u = env.ANTHROPIC_BASE_URL, t = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY, m = env.ANTHROPIC_MODEL; return u && t && m ? { baseUrl: u, token: t, model: m, own: true } : null; }
  async function model() {
    const m = own(); if (m) return { ...m, own: true }; if (gateway && Date.now() - gateway.at < 600000) return gateway;
    if (!account) return null; let r; try { r = await call('/alms/claude', { method: 'POST', body: {} }); } catch (e) { r = null; }
    if (r && r.ok) return (gateway = { baseUrl: r.j.baseUrl, token: r.j.token, model: r.j.model, own: false, at: Date.now() });
    return claudeEnv();
  }
  function setModel(m) {
    if (!m || m.reset) { fs.rmSync(ownFile, { force: true }); return; }
    let u; try { u = new URL(String(m.baseUrl)); } catch (_) { throw shown('模型地址要写完整，比如 https:// 开头。', 400); }
    if (u.protocol !== 'https:' && !/^(127\.0\.0\.1|localhost)$/.test(u.hostname)) throw shown('模型地址要用 https:// 开头。', 400);
    if (!m.token || !m.model) throw shown('地址、key 和模型名三样都要填。', 400);
    writePrivate(ownFile, JSON.stringify({ baseUrl: u.href.replace(/\/+$/, ''), token: String(m.token).trim(), model: String(m.model).trim() }));
  }

  function reveal(file) { const [cmd, args] = WIN ? ['explorer.exe', ['/select,' + file]] : process.platform === 'darwin' ? ['open', ['-R', file]] : ['xdg-open', [path.dirname(file)]]; const c = cp.spawn(cmd, args, { stdio: 'ignore', detached: true }); c.on('error', () => {}); c.unref(); }

  return {
    today: dev && /^\d{4}-\d{2}-\d{2}$/.test(env.AMA_TODAY || '') ? env.AMA_TODAY : '',
    usage: (u) => { try { fs.appendFileSync(path.join(dir, 'usage.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...u }) + '\n', { mode: 0o600 }); } catch (_) {} }, // 只有 token 数，没有内容
    site, root: () => root, folder: root, setup: () => setup, onChange: (f) => { changed = f; }, onMemory: (f) => { adopt = f; }, onFiles: (f) => { moved = f; }, online, pull, agent, linkModel,
    sync: () => ({ ...workState, both: work.both() }), syncSeen: () => work.seen(), syncWork, workSoon, prepare, loginUrl, redeem, signOut, useAccount,
    outline: () => mergeOutline(readJson(path.join(root, 'ama', 'outline.json')), config), signedIn: () => !!account, email: () => (account ? account.email : ''), learnerKey: learner,
    path: ownPath, setPath: (p) => fs.writeFileSync(path.join(root, 'my-path.json'), JSON.stringify({ path: p }) + '\n'),
    booking, model, setModel, ownModel: () => !!own(),
    /** fixed：课程里写好的台词，不含学员的话。存在这台电脑上，同一句不再下载 */
    async speech(text, fixed) {
      const f = fixed && path.join(dir, 'voice', crypto.createHash('sha256').update(text).digest('hex') + '.mp3');
      if (f) try { return fs.readFileSync(f); } catch (_) {}
      const get = () => call('/course/voice/speak', { method: 'POST', body: { text, ...(fixed ? { fixed: true } : {}) }, raw: true });
      let r = await get(); if (r.status === 429 || r.status >= 500) { await new Promise((ok) => setTimeout(ok, 1500)); r = await get(); }
      if (!r.ok) throw shown('声音这会儿出不来，先看字幕。', 503);
      const mp3 = Buffer.from(await r.arrayBuffer()); if (f && mp3.length) try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', mp3); fs.renameSync(f + '.tmp', f); } catch (_) {}
      return mp3;
    },
    async hear(wav) { const f = new FormData(); f.append('audio', new Blob([wav], { type: 'audio/wav' }), 'a.wav'); let r; try { r = await fetch(api + '/course/voice/stt', { method: 'POST', headers: account ? { authorization: 'Bearer ' + account.token } : {}, body: f, signal: AbortSignal.timeout(30000) }); } catch (_) { throw shown('没听清，再说一遍。', 503); } const j = await r.json().catch(() => ({})); if (!r.ok) throw shown('这会儿听不了，先打字吧。', 503); return j.text || ''; },
    load: (k) => readJson(memFile(k)), save, log,
    async run(args, timeout) { const r = await py(args, timeout); return { ok: r.ok, out: r.out }; }, talk, llm, setLlm, envSet, setEnv,
    async check(source) { const r = await py(['-m', 'camp.check', source, '--json'], 60000); try { const j = JSON.parse(r.stdout.trim().split('\n').pop()); if (Array.isArray(j.checks)) return { items: j.checks.map((c) => ({ title: String(c.title), ok: c.ok === true, hint: String(c.hint || '') })) }; } catch (_) {} log('check: ' + r.out.slice(-300)); return { items: [], error: '检查没跑起来，点「再检查一次」试试。' }; },
    submitted: (source) => { const h = homeworkOf(source); return (h && subs[h.id]) || null; },
    async act(name, a) { if (name === 'submit') return submit(a.source); if (name === 'open') { reveal(a.file); return { note: '在文件夹里给你选中了。' }; } return {}; },
  };
}
/** 人设和教学要求：去掉控制字符，最多 2000 字。服务器存的时候也洗过，这里再洗一次：服务器的版本可能更旧或更新 */
const cleanPrompt = (t) => typeof t === 'string' ? t.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 2000) : '';
/** 课程仓库里的标准大纲 + 管理台改过的：开课日期、顺序、开没开、必学还是选学、人设和教学要求 */
function mergeOutline(base, conf) {
  const units = (base && Array.isArray(base.units) ? base.units : []).filter((u) => u && typeof u.id === 'string').map((u) => ({ ...u })), c = conf && typeof conf === 'object' ? conf : {}, over = Array.isArray(c.units) ? c.units : [];
  const by = new Map(units.map((u) => [u.id, u])), out = [];
  for (const o of over) { const u = o && by.get(o.id); if (!u) continue; by.delete(o.id); if (typeof o.open === 'boolean') u.open = o.open && u.ready !== false && !!u.lesson; if (['core', 'more', 'deep'].includes(o.level)) u.level = o.level; out.push(u); }
  return { units: [...out, ...units.filter((u) => by.has(u.id))], start: typeof c.start === 'string' ? c.start : '', prompt: cleanPrompt(c.prompt) };
}
module.exports = { makeHost, mergeOutline, courseOwned, siteOf, SITES, COURSE, writePrivate, findPython };
