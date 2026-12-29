'use strict';
/**
 * 阿布的课堂服务：只在这台电脑上开的一个小网站（127.0.0.1，随机端口）,学员在浏览器里上课。
 * 由 openlabs 插件启动（run.js），学员在 Claude Code 里输入 /lab 或者说「开始上课」就打开。进度只有一份，放在这里。令牌和模型 key 只留在这一侧，网页拿不到。
 *
 * 谁能连进来：浏览器带着一次性的入场券进来，换成 HttpOnly cookie；插件用只有本人读得到的文件里的钥匙要入场券。
 * Host 必须是本机地址，改东西的请求还要同源 + 自定义头 —— 别的网站、同一网络里别的电脑都进不来。
 *
 * 在线课堂（o.online = { key, port }）：同一份程序跑在学员自己的沙箱里。网页在 OpenLabs 网站上，登录、名单、同源都由网站那一侧查过，
 * 再带着 x-ama-key 转到这里；没有这把钥匙的请求一律不理。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { makePlan, planText, minutesOf, localToday, isDate } = require('./plan');
const guides = require('./guide');
const { makeBrain, whyFailed, clean, TAG } = require('./brain');
const { mergeMemory, sameMemory } = require('./merge');

const WEB = path.join(__dirname, 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.webp': 'image/webp', '.json': 'application/json; charset=utf-8' };
const PROFILE_KEYS = ['name', 'job', 'coding', 'goal', 'minutes', 'style', 'agent'];
const LESSON_RE = /^[a-z][a-z0-9-]{1,40}$/;
const CODE_RE = /^(?!.*(?:^|\/)\.)[\w./-]+\.(?:py|md|txt|json|toml)$/; // 不含任何以点开头的文件和目录(.env 之类)
const CHAT_KEEP = 40, EVENT_KEEP = 300;
const str = (v, n = 200) => (typeof v === 'string' ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
const keepLines = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 600) : '');
const keepLong = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 6000) : '');
const hashOf = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 24);
const tidy = (t) => t.replace(/\r\n/g, '\n');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };

const CONTACT = ['wechat'];
const cleanContact = (c) => { const out = {}; for (const k of CONTACT) if (c && str(c[k], 60)) out[k] = str(c[k], 60); return out; };
const blank = () => ({ v: 1, contact: {}, profile: null, notes: [], units: {}, chat: [], events: [], voice: true, updatedAt: '', profileAt: '', clearedAt: '', gone: [], seat: null });
/** 存下来的东西可能是旧版本写的、或者从服务器取回来的：只认得的字段才留 */
function cleanMemory(raw) {
  const m = blank(); if (!raw || typeof raw !== 'object') return m;
  if (raw.profile && typeof raw.profile === 'object') { const p = {}; for (const k of PROFILE_KEYS) p[k] = str(raw.profile[k]); if (['pro', 'basic'].includes(raw.profile.path)) p.path = raw.profile.path; if (p.name) m.profile = p; }
  m.notes = (Array.isArray(raw.notes) ? raw.notes : []).filter((n) => n && str(n.text)).slice(-30).map((n) => ({ id: str(n.id, 20) || crypto.randomBytes(5).toString('hex'), text: str(n.text, 120), why: str(n.why, 160), unit: str(n.unit, 40), at: str(n.at, 30) }));
  for (const [id, u] of Object.entries(raw.units && typeof raw.units === 'object' ? raw.units : {})) if (LESSON_RE.test(id) && u && typeof u === 'object') {
    const help = {}; for (const [k, x] of Object.entries(u.help && typeof u.help === 'object' ? u.help : {}).slice(0, 40)) if (LESSON_RE.test(k) && x && ['self', 'told', 'kept', 'open', 'left'].includes(x.how)) help[k] = { how: x.how, due: x.due === true, asked: Math.min(9, Number(x.asked) || 0), i: Number(x.i) || 0, point: LESSON_RE.test(x.point || '') ? x.point : '', at: str(x.at, 30) };
    const points = {}; for (const [k, p] of Object.entries(u.points || {})) if (LESSON_RE.test(k) && p && ['done', 'said', 'review'].includes(p.s)) points[k] = { s: p.s, why: str(p.why, 160), at: str(p.at, 30) };
    m.units[id] = { ...(['pro', 'basic'].includes(u.path) ? { path: u.path } : {}), at: Math.max(0, Math.min(99, Number(u.at) || 0)), points, help, done: u.done === true, stuck: str(u.stuck, 80), twice: u.twice && str(u.twice.a, 600) ? { q: str(u.twice.q), a: keepLines(u.twice.a), b: keepLines(u.twice.b) } : null, startedAt: str(u.startedAt, 30), doneAt: str(u.doneAt, 30), movedAt: str(u.movedAt, 30) };
  }
  m.chat = (Array.isArray(raw.chat) ? raw.chat : []).filter((c) => c && str(c.text, 1000)).slice(-CHAT_KEEP).map((c) => ({ me: !!c.me, text: str(c.text, 1000), at: str(c.at, 30) }));
  m.events = (Array.isArray(raw.events) ? raw.events : []).slice(-EVENT_KEEP).filter((e) => e && str(e.kind, 20)).map((e) => ({ kind: str(e.kind, 20), unit: str(e.unit, 40), i: Number(e.i) || 0, text: str(e.text, 300), ok: typeof e.ok === 'boolean' ? e.ok : undefined, at: str(e.at, 30) }));
  m.profileAt = str(raw.profileAt, 30); m.clearedAt = str(raw.clearedAt, 30); m.gone = (Array.isArray(raw.gone) ? raw.gone : []).map((x) => str(x, 20)).filter(Boolean).slice(-100);
  if (raw.seat && str(raw.seat.id, 20)) m.seat = { id: str(raw.seat.id, 20), online: raw.seat.online === true, at: str(raw.seat.at, 30) };
  m.contact = cleanContact(raw.contact); m.voice = raw.voice !== false; m.updatedAt = str(raw.updatedAt, 30);
  return m;
}

/** 实验记录(results.json)→ 跑了几次、有没有换成自己的、念出来要用的几个词 */
function runDigest(want, file) {
  const data = readJson(file), list = data && Array.isArray(data[want.exp]) ? data[want.exp].filter((r) => r && typeof r === 'object') : [], last = list[list.length - 1];
  if (!last) return { count: 0, done: false, changed: false, vars: {} };
  const temps = (r) => JSON.stringify((r.runs || []).map((x) => x && x.temperature)), first = { prompt: '找工作最难的是', temps: '[0.2,1,2]' };
  const own = (r) => (want.changed === 'prompt' ? r.prompt !== first.prompt : want.changed === 'temps' ? r.prompt !== first.prompt || temps(r) !== first.temps : true);
  const mine = [...list].reverse().find(own) || last, top = Object.keys(mine.top || {});
  const ctx1 = mine.context && mine.context['1'] ? Object.keys(mine.context['1'])[0] : '';
  const vars = { prompt: str(mine.prompt, 40), top: str(top[0], 20), table: Object.entries(mine.top || {}).slice(0, 3).map(([w, n]) => `${w} ${Math.round(Number(n) * 1000) / 10}%`).join('、').slice(0, 80), kinds: (mine.runs || []).map((r) => `温度 ${Number(r.temperature)} 写出 ${Number(r.different)} 种`).join(',').slice(0, 160), city: str(ctx1, 20) };
  const changed = list.some(own);
  return { count: list.length, changed, done: list.length >= (want.times || 1) && changed, vars };
}

/** d = host.js 的 makeHost()；o = { version, quit } */
/** 检查的提示里写的是命令，学员在大屏上看不到终端：换成「到哪一步点运行」 */
function sayStep(hint, beats) {
  const of = beats.filter((b) => b.cmd || (b.run && b.file)).map((b) => ({ title: b.title, line: (b.cmd || [b.file]).join(' ') }));
  return String(hint).replace(/(运行(?:一次)? )?python ((?:-m )?[\w./-]+(?: [\w-]+)*)/g, (all, go, line) => {
    const file = line.replace(/^-m /, '').split(' ')[0], m = of.find((x) => x.line === line) || of.find((x) => x.line.startsWith(line)) || of.find((x) => line === file && x.line.includes(file)) || of.find((x) => line.startsWith(x.line));
    return m ? (go ? `到「${m.title}」那一步点「运行」` : `「${m.title}」`) : all;
  });
}
function makeClassroom(d, o = {}) {
  let key = crypto.randomBytes(24).toString('base64url');
  const brain = makeBrain(d.usage, async () => { const c = await d.model(); if (!c) { const e = new Error('no_model'); e.status = 401; throw e; } return c; });
  let server = null, port = 0, unitId = '', mem = blank(), who = null, checks = null, checkError = '', clients = new Set(), stamps = '', timer = null, minute = null, peek = null, touched = '', modelOk = true, saveTimer = null, outline = { units: [], start: '' }, used = Date.now(); const tickets = new Map();
  const now = () => new Date().toISOString(), seat = crypto.randomBytes(6).toString('hex'), online = o.online || null; let other = null; // other：几分钟内在别处也上过课

  const lessonFile = (id) => { const f = path.join(d.root(), 'ama', 'lessons', id), pro = f + '-pro.json'; return d.path() === 'pro' && fs.existsSync(pro) ? pro : f + '.json'; };
  const lesson = () => { if (!LESSON_RE.test(unitId)) return null; const l = readJson(lessonFile(unitId)); return l && Array.isArray(l.beats) && l.beats.length ? l : null; };
  const prog = () => {
    const u = (mem.units[unitId] ||= { at: 0, points: {}, done: false, stuck: '', twice: null, startedAt: now(), doneAt: '', movedAt: '' });
    if (!u.done || !u.path) u.path = lessonFile(unitId).endsWith('-pro.json') ? 'pro' : 'basic'; // 学的是哪份课文：两份的步骤不一样，老师看进度时要对得上
    return u;
  };
  const inRoot = (rel) => { // 课程目录里的文件，跟着符号链接走出去的也不行
    if (typeof rel !== 'string' || !CODE_RE.test(rel) || rel.split('/').includes('..')) return null;
    const full = path.join(d.root(), rel); try { const real = fs.realpathSync(full), top = fs.realpathSync(d.root()); return real.startsWith(top + path.sep) && fs.statSync(real).size < 300000 ? real : null; } catch (_) { return null; }
  };
  /** 课程自带的东西（检查、评分、大纲）只能看；学员的文件才能改 */
  const readOnly = (rel) => !(lesson()?.edit || []).includes(rel) && readOnlyAlways(rel);
  const readOnlyAlways = (rel) => !/\.(?:py|md|txt)$/.test(rel) || /^(?:camp|grader|ama|mentor)\/|(?:^|\/)tests\/|^(?:AGENTS|CLAUDE|README)\.md$|homework\.md$/.test(rel);
  /** 这一步是「改这个文件，再运行一条写好的命令」 */
  const cmdOn = (rel) => { const l = lesson(), x = l && l.beats[Math.min(prog().at, l.beats.length - 1)]; return x && x.cmd && x.file === rel ? x : null; };
  const runnable = (rel) => !!lesson() && lesson().beats.some((x) => x.run && x.file === rel);
  function files() {
    const l = lesson(), out = [], seen = new Set(), add = (file, title) => { if (!seen.has(file) && inRoot(file)) { seen.add(file); out.push({ file, title: title || file.split('/').pop(), ro: readOnly(file) }); } };
    for (const [file, title] of Object.entries(l.files || {})) add(file, title);
    let names = []; try { names = fs.readdirSync(path.join(d.root(), l.source)).sort(); } catch (_) {}
    for (const n of names) if (/\.(?:py|md|txt|json)$/.test(n) && n !== 'rubric.json') add(l.source + '/' + n);
    return out;
  }
  /** 课程脚本里写好的一步 → 要运行的命令。网页只能说「第几步」，不能自己给命令 */
  function commandOf(beat, input) {
    const cmd = Array.isArray(beat.cmd) && beat.cmd.every((x) => typeof x === 'string') ? [...beat.cmd] : beat.run || beat.chat ? inRoot(beat.file) && [beat.file] : null; if (!cmd) throw bad(400, '这一步没有可以运行的东西');
    const text = beat.input !== undefined ? str(input, 500) : ''; if (beat.input !== undefined) { if (text) cmd.push(text); else if (beat.input) throw bad(400, '先写一句再运行'); } // input 是空的：可以不写
    return cmd;
  }
  /** 课程脚本里点名的那几个 .env 名字：只说填没填，值不出这一侧 */
  const envOf = (beat) => (beat && Array.isArray(beat.env) ? beat.env.map((x) => x && x.name).filter((n) => typeof n === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(n) && !/^(?:LLM|OPENLABS|ALMS|PYTHON|LD|DYLD)_|^PATH$/.test(n)) : []);
  const timeoutOf = (beat) => Math.min(900, Math.max(10, Number(beat.timeout) || 120)) * 1000;
  let live = null; const tails = {}; // tails：这一节最近几次运行的输出，只在内存里
  const tail = (i, out) => { const k = unitId; tails[k] = { ...(tails[k] || {}), [i]: String(out).slice(-1500) }; };
  const emit = (o) => { const s = `event: live\ndata: ${JSON.stringify(o)}\n\n`; for (const c of clients) c.write(s); };
  const stopLive = () => { if (live) { const p = live; live = null; p.kill(); } };
  function writeFile(rel, text, hash, force) {
    const f = inRoot(rel); if (!f) throw bad(404, '没找到这个文件'); if (readOnly(rel)) throw bad(403, '这个文件是课程自带的，只能看。');
    if (typeof text !== 'string' || Buffer.byteLength(text) > 200000) throw bad(413, '内容太长了');
    const raw = fs.readFileSync(f, 'utf8'); const next = tidy(text); if (hash && hashOf(tidy(raw)) !== hash && next !== tidy(raw) && !force) return { conflict: true };
    fs.writeFileSync(f, raw.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next); worked(); return { hash: hashOf(next) };
  }
  /** 「## 标题」下面的一格：读出学员写的、写回去，别的内容不动 */
  const HOLE = '（写在这里）', esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const sectionRe = (t) => new RegExp('(^##[ \\t]+' + esc(t) + '[ \\t]*\\n)([\\s\\S]*?)(?=^##[ \\t]|(?![\\s\\S]))', 'm');
  function readForm(form, text) { return form.map((f) => { const m = sectionRe(f.title).exec(text); if (!m) return ''; let v = m[2]; if (f.help) v = v.replace(f.help, ''); v = v.replace(HOLE, '').trim(); if (f.list) return v.split('\n').map((l) => l.replace(/^\s*[-*]\s*(?:\[[ xX]?\])?\s*/, '').trim()).filter(Boolean).join('\n'); if (!f.options) return v; const on = f.options.filter((o) => v.split('\n').some((l) => l.replace(/^[-*\s]+/, '').trim() === o)); return on.length === 1 ? on[0] : ''; }); }
  function writeForm(form, text, values) { form.forEach((f, i) => { if (typeof values[i] !== 'string') return; const box = /- \[[ xX]?\]/.test((sectionRe(f.title).exec(text) || [])[2] || ''); let v = tidy(values[i]).replace(/^##/gm, '＃＃').trim().slice(0, 4000); if (f.list) v = v.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => (box ? '- [ ] ' : '- ') + l).join('\n'); const re = sectionRe(f.title); if (!re.test(text)) text = text.replace(/\n*$/, '\n\n## ' + f.title + '\n'); text = text.replace(re, (_, head) => head + '\n' + (f.help ? f.help + '\n\n' : '') + (f.options ? (f.options.includes(v) ? '- ' + v : f.options.map((o) => '- ' + o).join('\n')) : v || HOLE) + '\n\n'); }); return text.replace(/\n+$/, '\n'); }
  const save = () => { mem.updatedAt = now(); mem.seat = { id: seat, online: !!online, at: mem.updatedAt }; const k = who, m = mem; clearTimeout(saveTimer); saveTimer = setTimeout(() => { if (k === who) d.save(k, m); }, 300); };
  const worked = () => { if (d.workSoon) d.workSoon(); }; // 学员的文件变了：过几秒存到他的账号里
  const event = (kind, i, text, ok) => { mem.events.push({ kind, unit: unitId, i, text: str(text, 300), ok, at: now() }); mem.events = mem.events.slice(-EVENT_KEEP); save(); };
  const chatted = (me, text) => { mem.chat.push({ me, text: str(text, 1000), at: now() }); mem.chat = mem.chat.slice(-CHAT_KEEP); save(); };
  /** 知识点只往上走：聊到过 → 会了；「会了」一定带着依据 */
  const point = (id, s, why, u = prog()) => { if (!id) return; if (s !== 'review' && Object.values(u.help || {}).some((x) => x.due && x.point === id)) return; /* 讲给他听的，要等他自己答对才算 */ const p = u.points, old = p[id]; if (old && old.s === 'done' && s !== 'review') return; if (old && old.s === s) return; p[id] = { s, why: str(why, 160), at: now() }; save(); };

  function proofs(l) { for (const p of l.points || []) if (p.proof && (checks || []).some((c) => c.title === p.proof && c.ok)) point(p.id, 'done', '检查通过：' + p.proof); }
  function runs(l) { const out = {}; for (const b of l.beats) if (b.want && b.want.exp) out[b.want.exp] = runDigest(b.want, path.join(d.root(), l.source, 'results.json')); return out; }
  /** 这一节还差什么：照检查、运行记录和交没交算，不听聊天里怎么说 */
  function left(l, r) {
    const p = prog(), out = l.beats.flatMap((b, i) => (b.want && b.want.exp && !(r[b.want.exp] || {}).done ? [`动手：${b.title}`] : b.twice && !p.twice ? [`动手：${b.title}`] : b.type === 'answer' && !(p.points[b.point] || {}).s ? [`回答：${b.ask || b.title}`] : b.type === 'write' && b.check && !(checks || []).some((c) => c.title === b.check && c.ok) ? [`写：${b.title}`] : []));
    if (!d.submitted(l.source)) out.push('交作业'); return out.map((x) => fill(x)).join('；');
  }
  /** 做在前面了：后面有几步的实验已经跑过，就告诉网页可以直接跳到哪。没答过的问题不跳 */
  function ahead(l, r) {
    const p = prog(), ok = (t) => [].concat(t).every((x) => (checks || []).some((c) => c.title === x && c.ok)); let to = 0;
    const met = (b) => (b.want && b.want.exp ? (r[b.want.exp] || {}).done : b.want && b.want.check ? ok(b.want.check) : b.type === 'write' && b.check ? ok(b.check) : null);
    if (met(l.beats[p.at] || {})) return 0;
    for (let i = p.at + 1; i < l.beats.length - 1; i++) { const b = l.beats[i], m = met(b); if (m) to = i + 1; else if (m === false || ['submit', 'wrap', 'model'].includes(b.type) || (b.type === 'answer' && !(p.points[b.point] || {}).s)) break; }
    return to;
  }
  /** 常写代码的人：第一步就能直接去动手 */
  const quick = (l) => (prog().at < 3 && /经常/.test((mem.profile || {}).coding || '') ? Math.max(0, l.beats.findIndex((b) => b.type === 'task' && b.step === 0)) : 0);
  /** 学到哪一节：点过的那节，不然就是开放的里面第一个没学完的 */
  /** 选的路径记在课程文件夹里，换一台电脑就没有了：从记忆里补上。不补的话，课文按入门、检查却按工程，永远过不去 */
  function ensurePath() {
    if (d.setup().step !== 'ready' || !mem.profile) return; const l = lesson(); if (!l || l.beats.some((b) => b.type === 'path')) return;
    const p = d.path(); if (p) { if (mem.profile.path !== p) { if (mem.profile.path) mem.profileAt = now(); mem.profile.path = p; save(); } return; }
    d.setPath(mem.profile.path || (/经常/.test(mem.profile.coding) ? 'pro' : 'basic')); mem.profile.path = d.path(); checks = null; save(); runCheck().catch(() => {});
  }
  /** 别处刚换过入门 / 工程：这边跟着换（本机自己换的，走 ensurePath） */
  function followPath() { const p = mem.profile && mem.profile.path; if (p && d.path && d.path() && d.path() !== p) { d.setPath(p); checks = null; const l = unitId && lesson(); if (l) prog().at = Math.min(prog().at, l.beats.length - 1); runCheck().catch(() => {}); } ensurePath(); }
  function pickUnit(id) { pick1(id); ensurePath(); }
  function pick1(id) {
    outline = d.outline(); const open = outline.units.filter((u) => u.open && u.lesson);
    const want = open.find((u) => u.id === id) || open.find((u) => u.id === unitId && !(mem.units[u.id] || {}).done) || open.find((u) => !(mem.units[u.id] || {}).done) || open.find((u) => u.id === unitId) || open[0];
    if (want && want.id !== unitId) { unitId = want.id; guide = null; checks = null; checkError = ''; stamps = ''; if (lesson()) prog(); runCheck().catch(() => {}); }
  }
  function plan() {
    if (!mem.profile || !outline.units.length) return null;
    return makePlan({ units: outline.units, start: isDate(outline.start) ? outline.start : '', today: d.today || localToday(), minutes: minutesOf(mem.profile.minutes), done: Object.keys(mem.units).filter((k) => mem.units[k].done) });
  }
  function state() {
    const l = lesson(), p = l ? prog() : null;
    if (l) proofs(l);
    const got = l ? d.submitted(l.source) : null, sub = got && { ...got, old: !!got.at && Date.parse(got.at) < Date.parse(p.startedAt) }, ran = l ? runs(l) : {};
    return {
      v: o.version, setup: d.setup(), folder: d.folder, email: d.email(), signedIn: d.signedIn(), contact: mem.contact, profile: mem.profile, notes: mem.notes, voice: mem.voice, plan: plan(), path: d.path(), touched,
      at: p ? Math.min(p.at, l.beats.length - 1) : 0, points: p ? p.points : {}, runs: ran, ahead: l ? ahead(l, ran) || quick(l) : 0, quick: !!l && !ahead(l, ran) && quick(l) > 0, twice: p ? p.twice || null : null, tails: tails[unitId] || {}, llm: d.llm ? d.llm() : '', env: l && d.envSet ? d.envSet(envOf(l.beats[p.at])) : {}, checks, checkError, submit: sub, said: l ? said(l, p.at) : '', guide: l ? guideView() : null,
      model: { ready: modelOk && d.signedIn(), own: d.ownModel() }, online: !!online, sync: d.sync ? d.sync() : null, elsewhere: other && Date.now() - Date.parse(other.at) < 300000 ? { online: other.online } : null,
      unit: l ? { id: unitId, title: l.title, steps: l.steps, points: (l.points || []).map(({ id, name }) => ({ id, name })), beats: l.beats.map(({ good, ...b }) => b) } : null, // 评判标准不给网页
    };
  }
  /** 他刚才答对的那句话：下一步要复制给 Claude Code 的话里直接带上，不用再填一遍 */
  const said = (l, at) => { const b = l.beats[at - 1]; if (!b || b.type !== 'answer') return ''; const e = mem.events.filter((x) => x.unit === unitId && x.kind === 'answer' && x.i === at - 1 && x.ok).pop(); return e ? e.text : ''; };
  /* ---- 答不上来时的引导：流程在 guide.js,问题和配图在课程仓库的 ama/help/<单元>.json。没有这个文件就和以前一样 ---- */
  let guide = null; const misses = {};
  const ladders = (id = unitId) => { const f = LESSON_RE.test(id) && readJson(path.join(d.root(), 'ama', 'help', id + '.json')); return f && Array.isArray(f.ladders) ? f.ladders.filter(guides.goodLadder) : []; };
  const helped = () => (prog().help ||= {});
  /** 能接上这一步的那一段：先看是不是同一个问题，再看是不是同一个知识点 */
  const ladderAt = (b) => { const all = ladders(); return all.find((x) => (x.asks || []).includes(b.ask || b.title)) || (b.type !== 'answer' && b.point && all.find((x) => x.point === b.point)) || null; };
  /** 已经学到的那几段，而且这一节还没引导过。没讲到的不拿出来，不然后面就没意思了 */
  const ladderList = () => { const l = lesson(), met = l.beats.slice(0, prog().at + 1); return ladders().filter((x) => !helped()[x.id] && met.some((b) => (x.asks || []).includes(b.ask || b.title) || (b.type === 'page' && b.point === x.point))); };
  const guideView = () => (guide ? { ...guides.view(guide), from: guide.from } : null);
  const guideStart = (x, from, o = {}) => { guide = { ...guides.start(x, { i: prog().at, ...o }), from, unit: o.unit || unitId, point: (o.own && o.own.point) || x.point }; return guides.question(guide).ask; };
  /** 一段走完：自己想通的算聊到过；讲给他听的记成要复习，过几步再问 */
  function guideDone() {
    if (!guide || guide.stage !== 'end' || guide.saved) return; guide.saved = true;
    const u = mem.units[guide.unit], h = (u.help ||= {}), old = h[guide.x.id] || {}, how = guide.end.how, due = how === 'told' || how === 'left';
    h[guide.x.id] = { how, due, asked: (old.asked || 0) + (guide.from === 'review' ? 1 : 0), i: guide.unit === unitId ? prog().at : old.i || 0, point: guide.point || '', at: now() };
    if (due) point(guide.point, 'review', (how === 'left' ? '先放下了，还要再看一次：' : '讲给你听过，还要再看一次：') + guide.x.title, u); else if (how !== 'open') point(guide.point, 'said', (how === 'kept' ? '过了一会儿再问，还记得：' : '一步一步自己想出来的：') + guide.x.title, u);
    if (!due && guide.from === 'answer') prog().stuck = '';
    event('guide', guide.i, `「${guide.x.title}」${{ told: '讲给他听的', left: '先放下了', self: '自己想通了', kept: '再问一次，答对了', open: '没有判断' }[how]}${guide.missed.length ? '，选错过：' + guide.missed.join('、') : ''}`);
  }
  /** 同一项检查连着三次没过，又不是程序报错：这里多半是没弄懂 */
  function stuckAgain(i, passed) { const b = lesson().beats[i], k = unitId + i; if (passed || !b) { misses[k] = 0; return {}; } misses[k] = (misses[k] || 0) + 1; const x = misses[k] >= 3 && !guide && ladderAt(b); if (!x || helped()[x.id]) return {}; const ask = guideStart(x, 'check'), lines = [guides.OPEN.check, ask]; chatted(true, lines.join('')); return { guide: guideView(), lines }; }
  /** 该不该回头问一句：这一节里隔了几步的，或者前面几节留下的。一次只问一个；同一节里只回头问一次，后面的课再问一次，不缠着他 */
  function reviewDue(i) {
    const l = lesson(), pickFrom = (id, most, ok) => { for (const [k, h] of Object.entries((mem.units[id] || {}).help || {})) if (h.due && h.asked < most && ok(h)) { const x = ladders(id).find((y) => y.id === k); if (x) return { x, unit: id, point: h.point }; } return null; };
    const t = l.beats[i].type; if (t === 'wrap' || t === 'model') return null;
    return pickFrom(unitId, 1, (h) => i - h.i >= 2 && (t === 'submit' || l.beats[i].step > (l.beats[h.i] || {}).step)) || (i === 1 ? Object.keys(mem.units).filter((id) => id !== unitId).reduce((got, id) => got || pickFrom(id, 2, () => true), null) : null);
  }

  /** 从聊天里记下以后用得上的了解。每走完一步就记，中途离开也不丢；没说够 min 句新的就不问模型 */
  let noted = '';
  async function remember(min) {
    const me = mem, unit = unitId, fresh = me.chat.filter((c) => !c.me && c.at > noted).length; if (fresh < min || !d.signedIn()) return; noted = now();
    try { const got = await brain.remember(brief()); if (me !== mem) return; for (const n of got) if (!mem.notes.some((x) => x.text === n.text)) mem.notes.push({ id: crypto.randomBytes(5).toString('hex'), unit, ...n, at: now() }); const mine = mem.notes.filter((n) => n.unit === unit).slice(0, -3); mem.notes = mem.notes.filter((n) => !mine.includes(n)).slice(-30); /* 一节最多留 3 条 */ save(); } catch (e) { failed(e); }
  }
  /** 这句是不是写好的台词（课文或网页里原样有的）。带了学员名字、或者是模型现说的，都不算 */
  const ownLine = (text) => { const has = (x) => (typeof x === 'string' ? x.replace(TAG, '').trim() === text : !!x && typeof x === 'object' && Object.values(x).some(has)); return has(lesson()) || (guide && has(guide.x)) || fs.readFileSync(path.join(__dirname, 'guide.js'), 'utf8').includes(`'${text}'`) || fs.readFileSync(path.join(WEB, 'app.js'), 'utf8').includes(`'${text}'`); };
  const push = () => { if (!clients.size) return; const s = `data: ${JSON.stringify(state())}\n\n`; touched = ''; for (const c of clients) c.write(s); };

  /** 模型要知道的情况：课、学员、走到哪、实验结果 */
  function brief(screen, view) {
    const l = lesson(), p = prog(), r = runs(l), b = l.beats[p.at] || {};
    const lines = Object.entries(r).map(([k, x]) => `${k}:跑了 ${x.count} 次${x.vars.prompt ? `，用的句子「${x.vars.prompt}」` : ''}${x.vars.top ? `，他看到的表：${x.vars.table}` : ''}${x.vars.kinds ? '，' + x.vars.kinds : ''}${x.vars.city ? `，只看 1 个词时说小林在${x.vars.city}` : ''}`);
    for (const c of checks || []) lines.push(`检查「${c.title}」：${c.ok ? '过了' : '没过，' + c.hint}`);
    for (const e of mem.events.filter((e) => e.unit === unitId).slice(-8)) lines.push(`${{ guess: '猜', answer: '回答', guide: '一步一步引导', play: '在大屏上试了' }[e.kind] || e.kind}:${e.text}${e.ok === undefined ? '' : e.ok ? '（说对了）' : '（还没说清）'}`);
    for (const [i, t] of Object.entries(tails[unitId] || {}).slice(-3)) lines.push(`运行「${(l.beats[i] || {}).title || ''}」最后的输出：\n${t.slice(-900)}`);
    return { lesson: l, at: p.at, tries: mem.events.filter((e) => e.unit === unitId && e.kind === 'answer' && e.i === p.at).length, path: d.path(), extra: d.outline().prompt || '', profile: mem.profile, notes: mem.notes, chat: mem.chat.slice(-16), progress: lines.join('\n') || '刚开始', plan: planText(plan()), left: left(l, r), view, screen, guides: ladderList().map(({ id, title, steps }) => ({ id, title, ask: steps[0].ask })), files: [...new Set(l.beats.map((x) => x.file).filter((f) => f && f.endsWith('.py')))], beat: b };
  }
  const failed = (e) => { if (e && [401, 403].includes(e.status)) modelOk = false; d.log('ama model: ' + (e && (e.message || e))); return whyFailed(e, d.ownModel && d.ownModel()); };

  async function runCheck() { const l = lesson(); if (!l || d.setup().step !== 'ready') return; const r = await d.check(l.source); checks = Array.isArray(r.items) ? r.items.map((c) => (c.hint ? { ...c, hint: sayStep(c.hint, l.beats) } : c)) : r.items; checkError = r.error || ''; proofs(l); push(); }
  /** 盯着这一节会改的几个文件：学员在别的编辑器里一跑、一存，这边也知道 */
  async function poll() {
    if (!clients.size) return; const l = lesson(); if (!l) return;
    const files = [...new Set([path.join(l.source, 'results.json'), 'my-path.json', ...l.beats.map((b) => b.file).filter(Boolean)])];
    const s = files.map((f) => { try { return f + fs.statSync(path.join(d.root(), f)).mtimeMs; } catch (_) { return f + '-'; } });
    const sub = JSON.stringify(d.submitted(l.source) || ''), next = JSON.stringify(s) + sub + d.signedIn();
    if (next === stamps) return; const old = stamps; stamps = next; if (!old) return;
    const was = JSON.parse(old.slice(0, old.indexOf(']') + 1)); touched = (files.find((f, i) => was[i] !== s[i]) || '').split(path.sep).join('/');
    push(); if (JSON.stringify(was) !== JSON.stringify(s)) { worked(); runCheck().catch(() => {}); }
  }

  /** 讲解页：课程仓库里提前做好的，拼上公共样式和小模型 */
  function pageHtml(name) {
    if (!LESSON_RE.test(name)) return null; const dir = path.join(d.root(), 'ama', 'pages');
    try {
      const base = fs.readFileSync(path.join(dir, '_base.html'), 'utf8'), corpus = fs.readFileSync(path.join(d.root(), 'day01', 'corpus.txt'), 'utf8').split(/\r?\n/).filter((x) => x.trim());
      const filled = base.split('{{corpus}}').join(JSON.stringify(corpus).replace(/</g, '\\u003c'));
      return fs.readFileSync(path.join(dir, name + '.html'), 'utf8').split('{{base}}').join(filled);
    } catch (_) { return null; }
  }

  const JUMP = /跳(?!舞|槽)|略过|直接(?:到|去|开始|进)|(?:回|倒|切|换)(?:到|去|回)|返回|(?:重新|再)(?:看|做|来)一?(?:遍|次|下)?|(?:去|到|看)[^，。？]{0,12}(?:那|这)一(?:步|段|部分)/;
  /** 写进作业的话其实是「我还没做」：不能说写得可以了 */
  const NOT_YET = /(?:还没|没有|没)(?:来得及)?(?:试|做|写|跑|想好|开始)|不知道(?:怎么|该怎么|该|要)?(?:写|设计|答|做|填|试)|不会(?:写|做|填)/;
  const praised = new Set();
  const posts = {
    async at(b) { const l = lesson(), p = prog(), i = Number(b.i), on = i === p.at + 1; guide = null; if (Number.isInteger(i) && i >= 0 && i < l.beats.length) { if (i === p.at + 1) { const done = l.beats[p.at]; if (done.type === 'page') point(done.point, 'said', '在大屏上试过'); } const next = (l.beats[i].step || 0) > (l.beats[p.at].step || 0); p.at = i; p.movedAt = now(); p.stuck = ''; stopLive(); save(); if (next) remember(3); const back = on && reviewDue(i); if (back) { const ask = guideStart(back.x, 'review', { review: true, unit: back.unit }); guide.point = back.point; const lines = [guides.OPEN.review, ask]; chatted(true, lines.join('')); return { guide: guideView(), lines }; } } return {}; },
    async profile(b) { const p = {}; for (const k of PROFILE_KEYS) p[k] = str(b[k]); if (!p.name) throw bad(400, '还不知道怎么称呼你'); if (mem.profile && mem.profile.path) p.path = mem.profile.path; mem.profile = p; mem.profileAt = now(); save(); push(); return {}; },
    async setting(b) { if (typeof b.voice === 'boolean') { mem.voice = b.voice; save(); } return {}; },
    async event(b) { if (['guess', 'play'].includes(b.kind)) event(b.kind, Number(b.i) || 0, b.text); return {}; },
    async forget(b) {
      if (b.all === true) { const keep = Object.fromEntries(Object.entries(mem.units).map(([k, u]) => [k, { ...u, points: Object.fromEntries(Object.entries(u.points).map(([n, p]) => [n, { ...p }])) }])); mem = { ...blank(), units: keep, clearedAt: now() }; } else { const id = str(b.note, 20); if (id && mem.notes.some((n) => n.id === id)) mem.gone = [...mem.gone, id].slice(-100); mem.notes = mem.notes.filter((n) => n.id !== id); }
      save(); push(); return {};
    },
    /** 两边都改过的文件：看到了，提示收起来 */
    async seen() { if (d.syncSeen) d.syncSeen(); push(); return {}; },
    async login() { return { url: d.loginUrl(port) }; },
    async logout() { d.signOut(); return {}; },
    async retry() { d.prepare(); return {}; },
    async unit(b) { const id = str(b.id, 40); pickUnit(id); if (id && id === unitId && prog().done) { prog().at = 0; save(); } /* 点一节学完的 = 想从头再看一遍 */ push(); return {}; },
    async contact(b) { mem.contact = cleanContact(b); save(); push(); return {}; },
    /** 约高老师：能不能约、几号能约由服务器说了算，这里只转达。微信号和聊天内容分开存，不给模型 */
    async booking() { return { ...(await d.booking('GET')), draft: { wechat: mem.contact.wechat || '', name: mem.profile ? mem.profile.name : '', note: await stuckNote() } }; },
    async book(b) { const wechat = str(b.wechat, 60), name = str(b.name, 60), note = str(b.note, 500); if (!wechat) throw bad(400, '留一个微信号，临时有变动时高老师好找到你。'); mem.contact = cleanContact({ wechat }); save(); return d.booking('POST', { wechat, name, note }); },
    async booked(b) { return d.booking('PATCH', { id: str(b.id, 60), status: b.cancelled ? 'cancelled' : 'booked' }); },
    async model(b) { d.setModel(b.reset ? { reset: true } : { baseUrl: str(b.baseUrl, 300), token: str(b.token, 400), model: str(b.model, 100) }); modelOk = true; push(); return {}; },
    async files() { return { files: files() }; },
    async file(b) { const f = inRoot(b.file); if (!f) throw bad(404, '没找到这个文件。刷新这一页再试一次。'); const text = tidy(fs.readFileSync(f, 'utf8')); return { file: b.file, text, lines: text.replace(/\n$/, '').split('\n'), hash: hashOf(text), ro: readOnly(b.file), run: runnable(b.file) || !!cmdOn(b.file) }; },
    async save(b) { return writeFile(b.file, b.text, str(b.hash, 40), b.force === true); },
    async form(b) {
      const beat = lesson().beats[Number(b.i)], f = beat && beat.form && inRoot(beat.file); if (!f) throw bad(404, '没找到这个文件。刷新这一页再试一次。');
      const text = tidy(fs.readFileSync(f, 'utf8')); if (!b.values || typeof b.values !== 'object') return { values: readForm(beat.form, text) };
      const r = writeFile(beat.file, writeForm(beat.form, text, b.values), hashOf(text)); if (r.conflict) throw bad(409, '这个文件刚刚在别处改过。刷新这一页再写。');
      await runCheck(); return {};
    },
    async twice(b) { const q = str(b.q); if (!q) throw bad(400, '先写一个问题'); let r; try { r = await brain.twice(q); } catch (e) { throw bad(502, failed(e)); } prog().twice = { q, ...r }; point('real-model', 'said', '问了两遍：' + q.slice(0, 60)); save(); push(); return prog().twice; },
    async answer(b) {
      const i = Number(b.i), beat = lesson().beats[i], text = str(b.text, 1500); if (!beat || beat.type !== 'answer' || !text) throw bad(400, '再说一遍好吗？');
      chatted(true, beat.ask); chatted(false, text);
      const x = ladderAt(beat), fresh = x && !helped()[x.id], ask = guides.TELL.test(text), dunno = guides.DUNNO.test(text);
      if (x && (ask || dunno)) { // 直接要答案、说不会：不用问模型
        event('answer', i, text, false); let lines = x.tell;
        if (fresh) { const q = guideStart(x, 'answer', { own: beat, i }); lines = ask ? guides.tell(guide, true) : [guides.OPEN.dunno, q]; guideDone(); }
        chatted(true, lines.join('')); return { ok: false, lines, guide: guideView() };
      }
      let r; try { r = await brain.judge(brief(), beat, text, fresh ? x : null); } catch (e) { r = { ok: null, lines: [failed(e), '你先往下走，这个问题交作业的时候还会再看到。'] }; }
      event('answer', i, text, r.ok === null ? undefined : r.ok); if (r.ok) point(beat.point, 'said', '说清楚了：' + beat.ask); else if (r.ok === false) { prog().stuck = beat.ask.slice(0, 80); save(); }
      if (r.ok === false && fresh) { const q = guideStart(x, 'answer', { own: beat, i, from: r.from }); r.lines = [guides.OPEN.wrong, q]; r.guide = guideView(); }
      chatted(true, r.lines.join('')); return r;
    },
    /** 引导里的一步。n = 点了第几个；text = 自己打字或说话；tell = 直接告诉我；leave = 先往下走；close = 看完了 */
    async guide(b) {
      const g = guide; if (!g) return { guide: null, lines: [] };
      if (b.do === 'close' || b.do === 'leave') { if (g.stage !== 'end') { guides.finish(g, 'left', []); guideDone(); } guide = null; return { guide: null, lines: [] }; }
      if (g.stage === 'end') return { guide: guideView(), lines: [] };
      const text = str(b.text, 1000), opts = guides.optionsOf(g), n = text ? guides.pickOf(text, opts) : -1; let lines = null;
      if (b.do === 'tell' || (text && n < 0 && guides.TELL.test(text))) { chatted(false, text || '直接告诉我'); lines = guides.tell(g, true); }
      else if (Number.isInteger(b.n) && opts[b.n]) { chatted(false, opts[b.n].t); lines = guides.pick(g, b.n); }
      else if (!text) throw bad(400, '没听清，再说一遍好吗？');
      else {
        chatted(false, text);
        if (n >= 0) lines = guides.pick(g, n); // 选项里就有「不会」的时候，这句是回答
        else if (guides.DUNNO.test(text)) lines = guides.dunno(g);
        else if (g.stage === 'own') { let r; try { r = await brain.judge(brief(), g.own, text); } catch (e) { r = { ok: null, lines: [failed(e), '你先往下走，这个问题交作业的时候还会再看到。'] }; } if (g !== guide) return { guide: guideView(), lines: [] }; event('answer', g.i, text, r.ok === null ? undefined : r.ok); lines = r.ok === null ? guides.finish(g, 'open', r.lines) : guides.own(g, r.ok, r.lines); }
        else { let r; try { r = await brain.hear(brief(), guides.question(g).ask, opts.map((o) => o.t), text); } catch (e) { failed(e); r = { pick: -1, lines: [] }; } if (g !== guide) return { guide: guideView(), lines: [] }; lines = r.asked ? r.lines : r.pick >= 0 ? guides.pick(g, r.pick) : guides.lost(g); }
      }
      guideDone(); chatted(true, lines.join('')); return { guide: guideView(), lines };
    },
    async review(b) {
      const beat = lesson().beats[Number(b.i)], f = beat && beat.type === 'write' && inRoot(beat.file); if (!f) throw bad(404, '没找到这个文件');
      await runCheck(); const text = tidy(fs.readFileSync(f, 'utf8')), values = beat.form ? readForm(beat.form, text) : [text.includes(HOLE) ? '' : text], c = beat.check && (checks || []).find((x) => x.title === beat.check);
      // 够不够只看两样：每一格写了没有、检查过没过。都好了就放行，不再挑毛病
      const empty = values.flatMap((v, i) => (v ? [] : [beat.form ? beat.form[i].title.replace(/^\d+[.、]\s*/, '') : beat.title])), yet = beat.form ? values.findIndex((v) => v && v.length < 40 && NOT_YET.test(v)) : -1; let lines;
      if (empty.length) lines = [empty.length === values.length && values.length > 1 ? '还没开始写呢，先从第一格写一句就行。' : `还差${empty.length > 1 ? ' ' + empty.length + ' 格' : '一格'}：「${empty[0]}」。写一句就行。`];
      else if (yet >= 0) lines = [`「${beat.form[yet].title.replace(/^\d+[.、]\s*/, '')}」这一格，你写的是还没做。`, beat.form[yet].help || '先回到前面那一步试一次，再把看到的写下来。', '交作业的时候会看这一格，补上再往下走。'];
      else if (c && !c.ok) { const parts = c.hint.split(/[；;]\s*/).filter(Boolean); lines = [parts.length > 1 ? `每一格都写了，还有 ${parts.length} 处要补。先补这一处：${parts[0]}` : '每一格都写了。还有一处要补：' + c.hint]; }
      else { const k = unitId + b.i, first = !praised.has(k); praised.add(k); lines = []; if (first) try { lines = await brain.praise(brief(), beat.title, values.join('\n\n')); } catch (e) { failed(e); } lines.push('写得可以了，点「继续」往下走。'); }
      lines = lines.map((x) => fill(x)); chatted(true, lines.join('')); const more = empty.length ? {} : stuckAgain(Number(b.i), !c || c.ok); return more.guide ? { guide: more.guide, lines: [...lines, ...more.lines] } : { lines };
    },
    async path(b) { if (b.path === 'pro' || b.path === 'basic') { guide = null; const was = lesson() && lessonFile(unitId); d.setPath(b.path); if (mem.profile) { mem.profile.path = b.path; mem.profileAt = now(); } const l = lesson(); if (l) prog().at = lessonFile(unitId) === was ? Math.min(prog().at, l.beats.length - 1) : 0; save(); await runCheck(); } return {}; },
    async finish() { const p = prog(); p.done = true; p.doneAt = p.doneAt || now(); save(); await remember(1); push(); return {}; },
    async act(b) {
      const l = lesson();
      if (b.do === 'check') { await runCheck(); const i = prog().at, w = l.beats[i].type === 'task' && l.beats[i].want && l.beats[i].want.check; return w && !b.quiet ? stuckAgain(i, [].concat(w).every((t) => (checks || []).some((c) => c.title === t && c.ok))) : {}; }
      if (b.do === 'submit') return (await d.act('submit', { source: l.source })) || {};
if (b.do === 'run') {
        const i = Number(b.i), beat = l.beats[i], own = beat && (beat.run || beat.cmd) && (!b.file || b.file === beat.file); if (!own && (!runnable(b.file) || !inRoot(b.file))) throw bad(400, '这个文件不能直接运行');
        const r = await d.run(own ? commandOf(beat, b.input) : [b.file], own ? timeoutOf(beat) : 120000); if (own) tail(i, r.out); await runCheck(); const w = own && beat.want && beat.want.check, ok = w && [].concat(w).every((t) => (checks || []).some((c) => c.title === t && c.ok)); return { ok: r.ok, out: sayStep(String(r.out || '').slice(-8000), lesson().beats), ...(w && (ok || r.ok) ? stuckAgain(i, ok) : {}) };
      }
      if (b.do === 'talk') { const i = Number(b.i), beat = l.beats[i]; if (!beat || !(beat.chat || (beat.serve && beat.cmd))) throw bad(400, '这一步不能对话'); stopLive(); let all = ''; const p = d.talk(commandOf(beat), (t) => { all = (all + t).slice(-8000); if (online && beat.serve) look(all); tail(i, all); emit({ out: t }); }, (code) => { if (live === p) live = null; emit({ end: true, code }); runCheck().catch(() => {}); }); live = p; return {}; }
      if (b.do === 'agent') { // 在线课堂：把这段话交给沙箱里的 Claude Code。做完自动检查
        const i = Number(b.i), beat = l.beats[i], text = keepLong(b.text); if (!online || !d.agent || !beat || !beat.prompt) throw bad(400, '这一步要在你自己的代码助手里做'); if (!text) throw bad(400, '先写一句再发'); if (live) throw bad(409, '它还在做上一件事，等它做完再说。');
        let all = ''; const p = await d.agent(text, b.more === true, (t) => { all = (all + t).slice(-8000); tail(i, all); emit({ out: t }); }, (code) => { if (live === p) live = null; worked(); emit({ end: true, code }); runCheck().catch(() => {}); }); live = p; return {};
      }
      if (b.do === 'type') { if (!live) throw bad(409, '它已经停了，点「重新开始」。'); live.write(str(b.text, 1000)); return {}; }
      if (b.do === 'env') { const names = envOf(l.beats[Number(b.i)]), v = {}; for (const n of names) if (b.values && str(b.values[n], 1000)) v[n] = str(b.values[n], 1000); if (!Object.keys(v).length) throw bad(400, '先填一项再存。'); d.setEnv(v); push(); return {}; }
      if (b.do === 'stop') { stopLive(); return {}; }
      if (b.do === 'llm') { await d.setLlm(b.own ? { baseUrl: str(b.baseUrl, 300), key: str(b.key, 400), model: str(b.model, 100) } : null); const r = await d.run(['-m', 'camp.llm'], 60000), ok = /连上了/.test(r.out); await runCheck(); push(); if (ok) return { ok }; throw bad(502, '没连上：' + (r.out.trim().split('\n').pop() || '').replace(/(sk-|plk_)[\w-]+/g, '$1***').slice(0, 160)); }
      if (b.do === 'open') { const f = inRoot(b.file); if (!f) throw bad(404, '没找到这个文件。刷新这一页再试一次。'); return (await d.act(b.do, { file: f, find: str(b.find) })) || {}; }
      throw bad(400, '不认识这个按钮');
    },
  };
  const fill = (s) => s.replace(/\{agent\}/g, (mem.profile && mem.profile.agent) || '你的智能体').replace(/\{name\}/g, (mem.profile && mem.profile.name) || '').replace(/\{\w+\}/g, '');
  /** 约老师时先替他写好「卡在哪」：只用课程里的事实，他能改 */
  async function stuckNote() { const l = lesson(); if (!l) return ''; const p = prog(), b = l.beats[Math.min(p.at, l.beats.length - 1)], r = mem.events.filter((e) => e.unit === unitId && e.kind === 'answer' && e.ok === false).slice(-1)[0]; return `学到「${l.title}」的「${l.steps[b.step] || ''}」。${p.stuck ? '卡在：' + p.stuck : r ? '没说清的问题：' + r.text.slice(0, 60) : ''}`.trim(); }
  const bad = (status, msg) => Object.assign(new Error(msg), { status, shown: true });

  /** 在线课堂里学员自己开的网页（只听 127.0.0.1）：在隔壁端口转一下，网站那一侧给他一个有时限的地址 */
  let peekTo = 0;
  function look(text) {
    const m = /http:\/\/(?:127\.0\.0\.1|localhost):(\d{4,5})/.exec(text); if (!m) return; peekTo = Number(m[1]); if (peek || peekTo === port) return;
    peek = http.createServer((q, s) => { if (!live) { s.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' }); return s.end('这个网页已经停下了。回到课堂再点一次「启动」。'); } const { host, ...headers } = q.headers; void host; for (const k of Object.keys(headers)) if (/^x-(?:daytona|forwarded|ama)/.test(k)) delete headers[k]; const r = http.request({ host: '127.0.0.1', port: peekTo, method: q.method, path: q.url, headers: { ...headers, host: `localhost:${peekTo}` } }, (a) => { s.writeHead(a.statusCode, a.headers); a.pipe(s); }); r.on('error', () => { if (!s.headersSent) s.writeHead(502); s.end(); }); q.pipe(r); });
    peek.on('error', () => { peek = null; }); peek.listen(online.port + 1, '0.0.0.0');
  }

  let busy = 0;
  async function chat(req, res, b) { busy++; try { return await chat1(req, res, b); } finally { busy--; } }
  async function chat1(req, res, b) {
    const text = str(b.text, 1000); if (!text) throw bad(400, '没听清，再说一遍好吗？');
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    const send = (o) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(o)}\n\n`); };
    const stop = new AbortController(); res.on('close', () => stop.abort());
    try {
      const here = lesson().beats[prog().at] || {}, x0 = b.view !== 'plan' && here.type === 'page' && guides.DUNNO.test(text) && ladderAt(here);
      if (x0 && !guide && !helped()[x0.id]) { chatted(false, text); const lines = [guides.OPEN.dunno, guideStart(x0, 'chat')]; for (const t of lines) send({ say: t }); send({ guide: guideView() }); chatted(true, lines.join('')); return void res.end(); }
      const r = await brain.chat(brief(keepLines(b.screen), str(b.view, 10)), text, send, stop.signal); chatted(false, text);
      if (r.go && (!JUMP.test(text) || r.go === brief().lesson.steps[brief().beat.step])) r.go = ''; // 模型有时没人叫也换步：他没说要跳，就留在原地
      const x1 = !guide && !r.book && !r.go && r.guide && ladderList().find((x) => x.id === r.guide);
      if (x1) { const first = /不|没/.test(text) ? guides.OPEN.dunno : guides.OPEN.chat, q = guideStart(x1, 'chat'); for (const t of [first, q]) { send({ say: t }); r.said.push(t); } send({ guide: guideView() }); r.draw = r.code = null; }
      if (r.draw) { send({ draw: r.draw }); event('draw', prog().at, r.draw.title); }
      if (r.book) send({ book: true });
      if (r.go) { const l = lesson(), i = l.beats.findIndex((x) => l.steps[x.step] === r.go); if (i >= 0 && i !== prog().at) send({ go: i }); }
      if (r.code) { const f = typeof r.code.file === 'string' && brief().files.includes(r.code.file) && inRoot(r.code.file); if (f) { const lines = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').split('\n'), q = str(r.code.quote, 200), at = q ? lines.findIndex((l) => l.includes(q)) : -1; if (at >= 0) send({ code: { file: r.code.file, lines, at, many: 1 } }); } }
      if (!r.said.length) { const t = r.go ? '好，我们直接到这一步。' : r.book ? '好，我帮你约高老师。右边留个微信号，再挑一个时间。' : r.draw ? '我画在右边了，你点点看。' : r.code ? '你看右边亮起来的那一行。' : '这句我没想好怎么说。你换个说法再问我一次？'; send({ say: t }); r.said.push(t); }
      chatted(true, r.said.map((x) => clean(x)).join(''));
    } catch (e) { if (!stop.signal.aborted) send({ say: failed(e) }); }
    res.end();
  }

  const read = (req, max) => new Promise((ok, no) => { const a = []; let n = 0; req.on('data', (c) => { n += c.length; if (n > max) { no(bad(413, '太长了')); req.destroy(); } else a.push(c); }); req.on('end', () => ok(Buffer.concat(a))); req.on('error', no); });
  const sameKey = (v) => { const a = Buffer.from(String(v || '')), b = Buffer.from(key); return a.length === b.length && crypto.timingSafeEqual(a, b); };
  const HEAD = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store', 'cross-origin-resource-policy': 'same-origin' };
  const APP_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; frame-src 'self' https://calendly.com; worker-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
  const PAGE_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'";

  const AGAIN = '课堂重新开过了。回到你的代码助手，说一声「开始上课」。';
  const note = (title, text, head = '') => `<!doctype html><meta charset="utf-8">${head}<title>阿布的课堂</title><body style="background:#e9f3eb;color:#22362d;font:20px/1.7 system-ui;padding:40px"><h1 style="font-size:32px">${title}</h1><p>${text}</p>`;
  const CLOSED = note('课堂没有打开', AGAIN);
  let want = '';
  async function handle(req, res) {
    const json = (status, o) => { res.writeHead(status, { ...HEAD, 'content-type': TYPES['.json'] }); res.end(JSON.stringify(o)); };
    try {
      if (online ? !sameKey(req.headers['x-ama-key']) : req.headers.host !== `127.0.0.1:${port}`) return json(403, { error: online ? '不允许' : '只能在这台电脑上打开' });
      if (online) res.setHeader('x-ama', '1'); // 网站那一侧靠它分清：是课堂回的，还是沙箱没醒
      const u = new URL(req.url, `http://127.0.0.1:${port}`), cookie = `ama${port}`;
      if (!u.pathname.startsWith('/plugin/') || u.pathname === '/plugin/ticket') used = Date.now();
      if (u.pathname.startsWith('/plugin/')) { // 插件来的：带钥匙头，浏览器页面加不了这个头
        if (!sameKey(req.headers['x-ama-key']) || req.headers.origin) return json(403, { error: '不允许' });
        if (u.pathname === '/plugin/info') { sync(); pickUnit(); const s = state(); return json(200, { version: o.version, setup: s.setup, folder: s.folder, unit: s.unit && { title: s.unit.title, step: s.unit.steps[s.unit.beats[s.at].step], done: (mem.units[unitId] || {}).done === true }, units: outline.units.map(({ id, title, open }) => ({ id, title, open: !!open, done: !!(mem.units[id] || {}).done })) }); }
        if (req.method !== 'POST') return json(404, {});
        if (u.pathname === '/plugin/ticket') { sync(); if (u.searchParams.get('unit')) want = str(u.searchParams.get('unit'), 40); if (d.setup().step === 'ready') { pickUnit(want); push(); } if (d.setup().error) d.prepare(); const t = crypto.randomBytes(18).toString('base64url'); tickets.set(t, Date.now() + 600000); return json(200, { url: `http://127.0.0.1:${port}/?t=${t}` }); }
        if (u.pathname === '/plugin/account') { let a = null; try { a = JSON.parse((await read(req, 5000)).toString('utf8')); } catch (_) {} return json(200, { used: d.useAccount(a, !!online), step: d.setup().step }); }
        if (u.pathname === '/plugin/update') { json(200, {}); if (o.update) o.update(); return; } // 现在就看看有没有新版
        if (u.pathname === '/plugin/quit') { json(200, {}); if (o.quit) o.quit(); return; }
        return json(404, {});
      }
      if (!online && req.method === 'GET' && u.pathname === '/auth') { // OpenLabs 登录完跳回来。跨站跳转不带 SameSite=Strict 的 cookie，所以给一页自己再跳一次；state + PKCE 保证是这里发起的
        let msg = ''; try { await d.redeem(u.searchParams.get('code'), u.searchParams.get('state')); } catch (e) { msg = e.shown ? e.message : '登录没成功，再试一次。'; }
        res.writeHead(200, { ...HEAD, 'content-type': TYPES['.html'], 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" }); return res.end(note(msg ? '登录没成功' : '登录好了', msg || '正在回到课堂…', msg ? '' : '<meta http-equiv="refresh" content="0;url=/">') + '<p style="padding:0 40px"><a href="/">回到课堂</a></p>');
      }
      if (!online && req.method === 'GET' && u.pathname === '/' && u.searchParams.has('t')) {
        const t = u.searchParams.get('t'), ok = (tickets.get(t) || 0) > Date.now(), c0 = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(cookie + '=')); tickets.delete(t);
        if (!ok && !(c0 && sameKey(c0.slice(cookie.length + 1)))) { res.writeHead(403, { ...HEAD, 'content-type': TYPES['.html'] }); return res.end(CLOSED); }
        res.writeHead(302, { ...HEAD, location: '/', 'set-cookie': `${cookie}=${key}; HttpOnly; SameSite=Strict; Path=/` }); return res.end();
      }
      const got = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(cookie + '='));
      if (!online && (!got || !sameKey(got.slice(cookie.length + 1)))) { if (u.pathname === '/') { res.writeHead(403, { ...HEAD, 'content-type': TYPES['.html'] }); return res.end(CLOSED); } return json(403, { error: AGAIN }); }
      if (req.method === 'GET') {
        if (u.pathname === '/api/state') { sync(); return json(200, state()); }
        if (u.pathname === '/api/events') { res.writeHead(200, { ...HEAD, 'content-type': 'text/event-stream; charset=utf-8' }); res.write(`data: ${JSON.stringify(state())}\n\n`); /* 连上就给一份：取状态和连上之间变过的不会漏掉 */ clients.add(res); const hi = online && setInterval(() => res.write('event: hi\ndata: 1\n\n'), 20000); res.on('close', () => { clearInterval(hi); clients.delete(res); }); fresh(); return; }
        if (u.pathname.startsWith('/page/')) { const html = pageHtml(u.pathname.slice(6)); if (!html) return json(404, { error: '没有这一页' }); res.writeHead(200, { ...HEAD, 'content-type': TYPES['.html'], 'content-security-policy': PAGE_CSP }); return res.end(html); }
        const rel = u.pathname === '/' ? 'index.html' : u.pathname.slice(1), f = /^(?:cast\/)?[a-z0-9-]+\.(?:html|css|js|webp)$/.test(rel) && path.join(WEB, rel);
        if (!f || !fs.existsSync(f)) return json(404, { error: '没有这一页' });
        res.writeHead(200, { ...HEAD, 'content-type': TYPES[path.extname(f)], 'content-security-policy': APP_CSP, ...(rel.startsWith('cast/') ? { 'cache-control': 'private, max-age=86400' } : {}) }); return void fs.createReadStream(f).pipe(res);
      }
      if (req.method !== 'POST' || (!online && (req.headers['x-ama'] !== '1' || req.headers.origin !== `http://127.0.0.1:${port}`))) return json(403, { error: '不允许' });
      if (u.pathname === '/api/hear') { const wav = await read(req, 2000000); return json(200, { text: str(await d.hear(wav), 1000) }); }
      let b; try { b = JSON.parse((await read(req, 260000)).toString('utf8') || '{}'); } catch (e) { throw e.shown ? e : bad(400, '没看懂这个请求'); }
      if (!b || typeof b !== 'object') throw bad(400, '没看懂这个请求');
      if (u.pathname === '/api/say') { const text = str(b.text, 400); if (!text) throw bad(400, '没有要念的话'); const mp3 = await d.speech(text, ownLine(text) || ownLine(text.replace(/下面/g, '右边'))); res.writeHead(200, { ...HEAD, 'content-type': 'audio/mpeg' }); return res.end(mp3); }
      sync(); if (!lesson() && !['profile', 'setting', 'forget', 'login', 'logout', 'retry', 'seen', 'unit', 'contact', 'booking', 'book', 'booked', 'model'].includes(u.pathname.slice(5))) throw bad(409, '课程还没准备好，稍等一下。');
      if (u.pathname === '/api/chat') return await chat(req, res, b);
      const f = Object.prototype.hasOwnProperty.call(posts, u.pathname.slice(5)) && posts[u.pathname.slice(5)]; if (!f) throw bad(404, '没有这个功能');
      return json(200, await f(b));
    } catch (e) { if (!e.shown) d.log('ama: ' + (e.message || e)); if (res.headersSent) return res.end(); json(e.status || 500, { error: e.shown ? e.message : '出了点小问题，再试一次。' }); }
  }

  /** 换了登录的人：换成那个人的记忆，别把上一个人的带过去 */
  function sync() { const k = d.learnerKey(); if (k === who) return; who = k; guide = null; mem = cleanMemory(d.load(k)); checks = null; modelOk = true; }

  d.onChange(() => { if (d.setup().step === 'ready') { sync(); pickUnit(want); if (!checks) runCheck().catch(() => {}); carry(); } push(); });
  /** 模型的 key 不跟着账号走：别处已经走过「接上模型」那一步，这边就用 OpenLabs 发的补上 */
  let carried = false;
  function carry() { if (carried || !d.linkModel || d.llm()) return; if (Object.entries(mem.units).some(([id, u]) => { const l = LESSON_RE.test(id) && readJson(lessonFile(id)), i = l ? (l.beats || []).findIndex((b) => b.type === 'model') : -1; return i >= 0 && (u.done || u.at > i); })) { carried = true; d.linkModel().then(push, () => {}); } }
  /** 从服务器取回来的记忆（别的电脑、网页上的课堂存的）：和手上这份合起来，谁的都不丢。原地改 mem，正等着存的那一份也跟着是新的 */
  d.onMemory((k, raw, contact) => {
    sync(); if (k !== who) return; const far = cleanMemory({ ...raw, contact }), m = mergeMemory(mem, far, { chat: CHAT_KEEP, events: EVENT_KEEP });
    if (far.seat && far.seat.id !== seat) other = far.seat;
    const mine = sameMemory(m, mem), theirs = sameMemory(m, far); if (!mine) { Object.assign(mem, m); followPath(); push(); } if (!theirs) save(); else if (!mine) d.save(k, mem);
  });
  if (d.onFiles) d.onFiles((files) => { for (const f of files) { touched = f; push(); } runCheck().catch(() => {}); });
  /** 打开网页、开着网页的时候，隔一会儿看看别处有没有新的 */
  let freshAt = Date.now();
  function fresh() { if (!d.pull || !d.signedIn() || d.setup().step !== 'ready' || Date.now() - freshAt < 20000) return; freshAt = Date.now(); d.pull().catch(() => {}); if (d.syncWork) d.syncWork().catch(() => {}); }

  return {
    /** again：更新后接着用原来的地址和钥匙，开着的网页自己就连上了 */
    async listen(again) {
      const at = (p) => new Promise((ok, no) => { server = http.createServer((q, s) => { handle(q, s); }); server.once('error', no); server.listen(p, online ? '0.0.0.0' : '127.0.0.1', ok); });
      if (online) { key = online.key; for (let i = 0; !server && i < 50; i++) try { await at(online.port); } catch (_) { server = null; await new Promise((r) => setTimeout(r, 200)); } if (!server) throw new Error('port busy'); }
      if (!server && again && Number.isInteger(again.port) && /^[\w-]{32}$/.test(again.key || '')) for (let i = 0; i < 25; i++) try { await at(again.port); key = again.key; break; } catch (_) { server = null; await new Promise((r) => setTimeout(r, 200)); }
      if (!server) await at(0);
      port = server.address().port; timer = setInterval(() => poll().catch(() => {}), 900); minute = setInterval(() => { if (clients.size) fresh(); }, 45000); sync(); return { port, key };
    },
    /** 现在换新版会不会打断人：没开着网页，或者不在一节课的中间 */
    idle: () => !live && !busy && Date.now() - used > 3000 && (!clients.size || !unitId || prog().at === 0 || prog().done === true),
    lastUsed: () => (clients.size ? Date.now() : used), state: () => { sync(); return state(); },
    close() { stopLive(); clearInterval(timer); clearInterval(minute); if (peek) peek.close(); for (const c of clients) c.end(); if (server) server.close(); server = null; },
  };
}
module.exports = { makeClassroom, cleanMemory, runDigest, blank, sayStep };
