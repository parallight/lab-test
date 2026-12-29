// 阿布的课堂。一次只给一件事：左边阿布说话，右边大屏，右下角只有一个主按钮。
// 课程内容在课程仓库的 ama/lessons/*.json;进度只有一份，在本机的课堂服务里(ama/server.js)。
import { Voice, Ears, notAnInterruption } from './voice.js';
import { face, mountFace } from './face.js';
import { call, listen, LOST, online, pageUrl, post, viewUrl, watchWake } from './net.js';

const $app = document.getElementById('app');
const tid = (id) => ({ 'data-testid': 'ama-' + id });
const h = (tag, attrs, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k in e && typeof v !== 'string') e[k] = v; else e.setAttribute(k, v);
  }
  for (const c of kids.flat(9)) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
};

let st = null;          // 服务端的状态
let view = 'door';      // door | intake | plan | lesson | record
let voice = new Voice();
let ears = null, listening = false;
let talk = { you: '', lines: [], now: -1, live: false };
let ui = {};            // 这一屏里的临时状态，换屏就清
let run = 0;            // 换屏 / 打断时加一，旧的回调作废
const el = {};          // 会单独更新的几块

/* ---------------- 说话 ---------------- */
const EMO = /[\[【]\s*(平静|开心|好奇|思考|惊讶|得意|委屈|坏笑)\s*[\]】]/g;
/** 手机上大屏在下面，不在右边 */
const small = () => innerWidth <= 640, here = (s) => (small() ? s.replace(/右边(?!是用)/g, '下面') : s);
function fill(s, more) { const v = { agent: st?.profile?.agent || '你的智能体', name: st?.profile?.name || '', ...more }; return here(s).replace(/\{(\w+)\}/g, (m, k) => v[k] ?? ''); }
function drawTalk() {
  if (!el.talk) return; el.talk.dataset.busy = String(!!face.thinking);
  el.talk.className = 'talk' + (talk.live && talk.lines.length > 1 ? ' live' : '');
  el.talk.replaceChildren(...(talk.you ? [h('p', { class: 'you' }, '你：' + talk.you)] : []), ...(talk.lines.length ? talk.lines.map((t, i) => h('p', { class: i === talk.now ? 'now' : '' }, t)) : [h('p', { class: 'soft' }, face.thinking ? '我想一下…' : '')]));
  if (talk.you && !talk.live) return;
  el.talk.querySelector('.now')?.scrollIntoView({ block: 'nearest' });
}
function hush() { voice.stop(); run++; face.thinking = false; }
/** 阿布开口：先停下上一段。字幕整段都在，正在念的那句加深 */
function speak(lines, { you = '', keep = false } = {}) {
  if (!keep) { voice.stop(); talk = { you, lines: [], now: -1, live: false }; }
  for (const raw of lines) line(raw);
  drawTalk();
}
function line(raw) {
  let emo = null; const text = here(raw).replace(EMO, (_, e) => { emo ??= e; return ''; }).trim(); if (!text) return;
  const t = talk, i = t.lines.push(text) - 1; t.live = !voice.muted && !!voice.ctx;
  voice.say(text, () => { if (t !== talk) return; t.now = i; face.emotion = emo || (i ? face.emotion : '开心'); drawTalk(); });
  drawTalk();
}
voice.onidle = () => { talk.live = false; talk.now = -1; if (!face.thinking) face.emotion = '平静'; drawTalk(); };

/** 学员说了一句话 / 打了一行字 */
async function ask(text) {
  text = text.trim(); if (!text) return;
  if (/(?:约|预约|预定|找|联系).{0,8}(?:老师|会议|开会|meeting)/i.test(text) && text.length < 40) { talk = { you: text, lines: [], now: -1, live: false }; return openBook(); }
  if (ui.onAnswer) { const f = ui.onAnswer; f(text); return; }
  hush(); const mine = run;
  talk = { you: text, lines: [], now: -1, live: false }; face.thinking = true; face.emotion = '思考'; drawTalk();
  try {
    const r = await call('chat', { body: { text, view, screen: ui.extraText || '' } });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || '');
    const rd = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = '';
    for (;;) {
      const { value, done } = await rd.read(); if (done) break;
      buf += value; let i;
      while ((i = buf.indexOf('\n\n')) >= 0) { const raw = buf.slice(0, i); buf = buf.slice(i + 2); if (mine !== run) { rd.cancel(); return; } if (raw.startsWith('data: ')) got(JSON.parse(raw.slice(6))); }
    }
  } catch (e) { if (mine === run) { face.thinking = false; line(e.message || '我这边网络断了一下，你再说一遍好吗？'); } }
  ui.extraText = '';
  if (mine === run) { face.thinking = false; drawTalk(); }
}
function got(m) {
  if (m.say) { face.thinking = false; line(m.say); }
  if (m.book) openBook(true);
  if (m.guide) openGuide(m);
  if (Number.isInteger(m.go)) jump(m.go, true);
  if (m.drawing) { ui.drawing = true; drawStage(); }
  if (m.draw) { ui.drawing = false; ui.extra = { type: 'draw', ...m.draw }; drawStage(); }
  if (m.nodraw) { ui.drawing = false; drawStage(); }
  if (m.code) { ui.extra = { type: 'code', ...m.code }; drawStage(); }
}

/* ---------------- 麦克风 ---------------- */
async function toggleMic() {
  if (listening) { ears?.close(); ears = null; listening = false; face.listening = false; drawMic(); return; }
  if (!Ears.ok()) { el.micNote.textContent = '这个浏览器不能录音，用打字也一样。'; el.micNote.hidden = false; return; }
  ears = new Ears({
    speaking: () => voice.speaking,
    start: () => { face.listening = true; if (voice.speaking) voice.duck(true); },
    sure: () => {},
    phrase: async (wav) => {
      face.listening = false; const spoken = voice.speaking ? talk.lines.join('') : '';
      try {
        const r = await call('hear', { body: wav, type: 'audio/wav' }); const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        voice.duck(false);
        if (!j.text || (spoken && notAnInterruption(j.text, spoken))) return;
        ask(j.text);
      } catch (e) { voice.duck(false); el.micNote.textContent = (e.message || '没听清') + ' 也可以打字。'; el.micNote.hidden = false; }
    },
  });
  try { await ears.open(); listening = true; el.micNote.hidden = true; } catch { ears.close(); ears = null; el.micNote.textContent = '没拿到麦克风。在浏览器的设置里允许这个网站用麦克风，或者直接打字。'; el.micNote.hidden = false; setTimeout(() => { if (el.micNote.textContent.startsWith('没拿到')) el.micNote.hidden = true; }, 12000); }
  drawMic();
}
function drawMic() { if (!el.mic) return; el.mic.textContent = listening ? '我在听' : '说话'; el.mic.classList.toggle('rec', listening); el.mic.setAttribute('aria-pressed', String(listening)); }

/* ---------------- 骨架 ---------------- */
function room() {
  el.talk = h('div', { ...tid('talk'), class: 'talk', 'aria-live': 'polite' });
  el.input = h('input', { ...tid('input'), type: 'text', placeholder: '跟阿布说…', 'aria-label': '和阿布说话', autocomplete: 'off' });
  el.mic = h('button', { type: 'button', onclick: toggleMic }, '说话');
  el.micNote = h('p', { class: 'soft', hidden: true, role: 'status' });
  el.steps = h('ol', { class: 'steps' }); el.stage = h('section', { class: 'stage' }); el.bar = h('div', { class: 'bars' }); el.tools = h('div', { class: 'tools' });
  $app.replaceChildren(h('div', { class: 'room' },
    h('header', { class: 'top' }, h('div', { class: 'name' }, '阿布', h('span', {}, '的课堂')), el.steps, el.tools, el.bar),
    h('aside', { class: 'ama' }, mountFace(() => { face.mouth = voice.lips(); }), el.talk, el.micNote,
      h('form', { class: 'ask', onsubmit: (e) => { e.preventDefault(); const t = el.input.value; el.input.value = ''; ask(t); } }, el.input, h('button', { ...tid('send'), type: 'submit' }, '发送'), el.mic)),
    el.stage));
  drawTop(); drawMic(); drawTalk();
}
/** 学员该知道的几件事：两边都改了同一个文件、代码还没存上、另一边也开着、课堂歇着 */
function drawBars() {
  if (!el.bar) return; const s = st.sync || {}, bar = (id, text, ...more) => h('p', { class: 'bar', role: 'status', ...tid('bar-' + id) }, h('span', {}, text), ...more), out = [];
  if (resting) out.push(bar('rest', resting));
  if (s.both?.length) { const x = s.both[0]; out.push(bar('both', `「${x.file}」在两个地方都改过，两份都留着：这里用的是 ${x.file}，另一份在 ${x.copy}。${s.both.length > 1 ? `还有 ${s.both.length - 1} 个文件也是这样。` : ''}`, h('button', { class: 'link', onclick: () => openFiles(x.copy) }, '看另一份'), h('button', { class: 'link', onclick: () => post('seen').then(refresh, () => {}) }, '知道了'))); }
  if (s.other) out.push(bar('other', '这个文件夹里是另一个账号的代码，所以没有存到你的账号里。要在这台电脑上学，请先把它挪走，再重新打开课堂。'));
  else if (s.error) out.push(bar('error', s.error));
  if (st.elsewhere && !hideElse) out.push(bar('else', (st.elsewhere.online ? '网页上的课堂' : '你电脑上的课堂') + '也开着。两边都会存，学到哪一步以最后动过的为准。', h('button', { class: 'link', onclick: () => { hideElse = true; drawBars(); } }, '知道了')));
  el.bar.replaceChildren(...out);
}
let resting = '', hideElse = false;
function drawTop() {
  if (!el.steps) return; drawBars();
  const names = view === 'intake' ? ['认识你'] : st.unit?.steps || [], at = view === 'intake' ? 0 : beat()?.step ?? 0;
  el.steps.replaceChildren(...names.map((n, i) => h('li', { class: i < at ? 'ok' : i === at ? 'on' : '', 'aria-current': i === at ? 'step' : null }, n)));
  el.tools.replaceChildren(...[
    h('button', { onclick: () => { voice.mute(!voice.muted); post('setting', { voice: !voice.muted }).catch(() => {}); drawTop(); drawTalk(); } }, (small() ? ['开声音', '关声音'] : ['打开声音', '关掉声音'])[voice.muted ? 0 : 1]),
    view !== 'intake' && ui.extra?.type !== 'book' ? h('button', { ...tid('book'), onclick: () => openBook() }, '约高老师') : null,
    view === 'lesson' && !ui.extra ? h('button', { onclick: openFiles }, small() ? '文件' : '项目文件') : null,
    view === 'lesson' || view === 'plan' ? h('button', { onclick: () => go('record') }, small() ? '记录' : '学习记录') : null,
    view === 'record' ? h('button', { onclick: () => go(st.profile ? 'lesson' : 'intake') }, '回到课上') : null].filter(Boolean));
}
const beat = () => st.unit?.beats[Math.min(st.at, st.unit.beats.length - 1)];
function go(v) { hush(); view = v; ui = {}; if (!el.stage?.isConnected) room(); drawTop(); drawStage(); if (small()) scrollTo(0, 0); enter(); }
function stage(kids, foot) {
  const to = view === 'lesson' && !ui.extra && st.ahead > st.at ? st.unit.beats[st.ahead] : null;
  if (el.stage.parentNode) el.stage.parentNode.dataset.beat = view === 'lesson' && !ui.extra ? beat()?.type || '' : '';
  el.stage.replaceChildren(h('div', { class: 'board' }, to ? h('p', { class: 'reply', ...tid('ahead') }, st.quick ? '你常写代码，前面几步可以跳过。' : '后面几步你已经自己做过了。', h('button', { class: 'link', onclick: () => jump(st.ahead) }, '直接到「' + fill(to.title || to.ask) + '」')) : null, kids), foot ? h('div', { class: 'foot' }, foot) : ''); }
const primary = (label, onclick, off) => h('button', { ...tid('next'), class: 'btn', onclick, disabled: !!off }, label);

/* ---------------- 门口 ---------------- */
function door() {
  if (st.setup?.step !== 'ready') return prep();
  const who = st.profile?.name;
  $app.replaceChildren(h('div', { class: 'door' }, mountFace(), h('div', { class: 'mid' },
    h('h1', { class: 'big' }, who ? who + '，欢迎回来' : '嗨，我是阿布'),
    h('p', {}, st.profile ? '我们接着上次的地方继续：' + (st.unit?.title || '') + '。' : '我会陪你一步一步，做出一个真正属于你的智能体。不会写代码也没关系。'),
    h('div', { class: 'opts' }, h('button', { class: 'btn', onclick: () => enterRoom(true) }, st.profile ? '继续上课' : '开始上课'), h('button', { class: 'btn2', onclick: () => enterRoom(false) }, '先不开声音')),
    h('p', { class: 'soft' }, online ? '可以说话，也可以打字。随时能停下。换成手机或电脑打开，也从同一个地方继续。' : '可以说话，也可以打字。随时能停下，下次从同一个地方继续。'))));
}
/* ---------------- 第一次打开：登录、拿课程、准备 Python。一步一步给他看 ---------------- */
const READY = online ? [['wake', '打开你的课堂'], ['course', '拿课程文件'], ['python', '准备运行环境']] : [['signin', '登录'], ['member', '核对名单'], ['course', '拿课程文件'], ['python', '准备运行环境']];
function prep() {
  const x = online && ['signin', 'member'].includes(st.setup.step) ? { ...st.setup, step: 'wake' } : st.setup, at = Math.max(0, READY.findIndex(([k]) => k === (x.step === 'not_member' ? 'member' : x.step)));
  const again = h('button', { class: 'btn', ...tid('retry'), onclick: () => (x.step === 'wake' ? begin() : post('retry').catch(() => {})) }, '再试一次');
  const login = async (e) => { const b = e.currentTarget; b.disabled = true; try { location.href = (await post('login')).url; } catch (err) { b.disabled = false; b.after(h('p', { class: 'reply' }, err.message)); } };
  const body = x.step === 'signin' ? [h('p', {}, '先用你报名时留的邮箱登录 OpenLabs。登录好会自动回到这里。'), x.error ? h('p', { class: 'reply', role: 'status' }, x.error) : null, h('div', { class: 'opts' }, h('button', { class: 'btn', ...tid('login'), onclick: login }, '去登录'))]
    : x.step === 'not_member' ? [h('p', { class: 'reply', role: 'status' }, '「' + x.email + '」不在这门课的名单里。换成报名时留的邮箱试试；还是不行，就联系你的班主任。'), online ? null : h('div', { class: 'opts' }, h('button', { class: 'btn', onclick: () => post('logout').catch(() => {}) }, '换个账号'), again)]
    : [h('ol', { class: 'ready' }, READY.map(([k, n], i) => h('li', { class: i < at ? 'ok' : i === at ? 'on' : '' }, h('i', { 'aria-hidden': 'true' }, i < at ? '✓' : ''), n, i === at && x.text ? h('small', {}, x.text) : null))), x.error ? [h('p', { class: 'reply', role: 'status' }, x.error), h('div', { class: 'opts' }, again)] : h('p', { class: 'soft' }, '第一次会久一点，一般一两分钟。以后打开就很快了。')];
  $app.replaceChildren(h('div', { class: 'door' }, mountFace(), h('div', { class: 'mid', ...tid('setup') }, h('h1', { class: 'big' }, x.step === 'signin' ? '嗨，我是阿布' : x.step === 'not_member' ? '这个账号还上不了课' : '我在准备教室'), body)));
}
async function enterRoom(sound) { voice.mute(!sound); if (sound) await voice.unlock().catch(() => {}); go(st.profile ? 'lesson' : 'intake'); }

/* ---------------- 认识你 ---------------- */
const QUESTIONS = [
  { k: 'name', q: '我该怎么称呼你？', say: ['嗨，我是阿布，很高兴认识你。', '先问你几个小问题，这样我才知道怎么讲你最听得懂。', '学的时候卡住了，随时可以说「我要约老师」，我帮你约高老师。'], hint: '写个昵称就好' },
  { k: 'job', q: '{name}，你现在主要在做什么？', say: ['{name}，你好呀。'], options: ['在读书', '运营或市场', '财务或行政', '产品或项目', '写程序', '正在找工作'], hint: '也可以自己写' },
  { k: 'coding', q: '你写过代码吗？', say: ['不管写没写过，都能学。我只是想知道从哪里讲起。'], options: ['从来没有', '改过一点点', '经常写'] },
  { k: 'goal', q: '你最希望自己的智能体帮你做什么？', say: ['后面我会一直用你的这件事来举例子。'], options: ['帮我找工作', '帮我省下重复的活', '帮我学新东西'], hint: '说得越具体越好，比如「每天早上帮我找 5 个新岗位」' },
  { k: 'minutes', q: '每天大概能拿出多少时间？', say: ['少一点也可以，我按你的时间来排。'], options: ['30 分钟', '1 小时', '2 小时'] },
  { k: 'style', q: '你喜欢我怎么讲？', say: ['每个人学东西的习惯不一样。'], options: ['先看例子，再讲道理', '先讲清道理，再动手', '少讲一点，直接动手'] },
  { k: 'agent', q: '最后，给你的智能体起个名字吧', say: ['从今天起，我们就一起把它做出来。'], hint: '比如：小助、阿福、求职搭子' },
];
function intake() {
  const a = (ui.a ||= { ...(st.profile || {}) }), i = (ui.i ??= 0), q = QUESTIONS[i];
  ui.onAnswer = null;
  if (!q) {
    const names = { name: '称呼', job: '现在在做', coding: '写代码', goal: '想让智能体', minutes: '每天', style: '喜欢的讲法', agent: '智能体的名字' };
    stage([h('div', { class: 'mid' }, h('h1', {}, '我记住了这些，对吗？'), h('dl', { class: 'facts' }, QUESTIONS.map((x, n) => [h('dt', {}, names[x.k]), h('dd', {}, a[x.k]), h('button', { class: 'link', onclick: () => { ui.i = n; ui.back = true; intake(); } }, '改一下')])),
      h('p', { class: 'soft' }, '这些只用来调整我讲课的方式。你随时能在「学习记录」里看到、改掉或删掉。'))],
    [h('span', { class: 'soft' }), primary('对，开始吧', async (e) => { e.target.disabled = true; await post('profile', a); await refresh(); go(st.plan ? 'plan' : 'lesson'); })]);
    if (!ui.asked) { ui.asked = 1; speak(['好，我都记下了。你看看有没有记错。']); }
    return;
  }
  const next = (v) => { v = String(v).trim().slice(0, 200); if (!v) return; a[q.k] = v; if (ui.back) { ui.back = false; ui.i = QUESTIONS.length; } else ui.i++; hush(); intake(); };
  ui.onAnswer = next;
  const input = h('input', { type: 'text', 'aria-label': fill(q.q, a), placeholder: q.hint || '也可以自己写', maxlength: 200 });
  stage([h('div', { class: 'mid' }, h('p', { class: 'soft' }, '第 ' + (i + 1) + ' 个问题，一共 ' + QUESTIONS.length + ' 个'), h('h1', { class: 'big' }, fill(q.q, a)),
    q.options ? h('div', { class: 'opts' }, q.options.map((o) => h('button', { class: 'opt', onclick: () => next(o) }, o))) : null,
    h('form', { class: 'field', onsubmit: (e) => { e.preventDefault(); next(input.value); } }, input, h('button', { class: 'btn2', type: 'submit' }, '好了')))],
  i ? [h('button', { class: 'link', onclick: () => { ui.i--; hush(); intake(); } }, '上一个问题')] : null);
  if (!q.options) input.focus();
  speak(q.say.map((s) => fill(s, a)));
}

/* ---------------- 计划 ---------------- */
const day = (d) => { const x = new Date(d + 'T00:00:00'); return x.getMonth() + 1 + ' 月 ' + x.getDate() + ' 日'; };
function plan() {
  const p = st.plan; if (!p) return go('lesson');
  const done = !!p.units.find((u) => u.id === st.unit?.id)?.done; // 课堂会自动换到下一节没学完的，还停在学完的这节 = 后面都没开放
  const more = done && p.units.find((u) => u.open && u.lesson && !u.done), start = (u) => async () => { await post('unit', { id: u.id }); await refresh(); go('lesson'); };
  const LEVEL = { core: '必学', more: '建议学', deep: '加深' };
  const later = p.units.filter((u) => !u.done && !u.date), row = (u) => h('li', {}, h('span', { class: 'soft' }, u.done ? '学完了' : u.date ? day(u.date) : '以后再补'), h('span', {}, u.open && u.lesson ? h('button', { class: 'link', onclick: start(u) }, u.title) : u.title, u.open ? null : h('span', { class: 'soft' }, '（还没开放）')), h('span', { class: 'tag' }, !p.fits && u.quick ? '先学' : LEVEL[u.level]));
  stage([h('h1', {}, p.fits ? '这是给你排的计划' : '时间有点紧，我们先抓重点'),
    h('p', {}, p.startsIn === null ? '开课时间还没定，先按你的节奏来。定了以后我会重新排。' : (p.startsIn > 0 ? '离直播课大概还有 ' + p.startsIn + ' 天' : '直播课已经开始了') + '，最晚开课后一周左右学完就来得及。时间有调整的话，我会重新排。', ' 每天 ' + p.minutes + ' 分钟。'),
    st.path ? h('p', { class: 'soft' }, '你现在走「' + (st.path === 'pro' ? '工程' : '入门') + '」：' + (st.path === 'pro' ? '核心的代码自己写。' : '代码由 AI 来写。') + ' ', h('button', { class: 'link', ...tid('path-swap'), onclick: async () => { await post('path', { path: st.path === 'pro' ? 'basic' : 'pro' }); await refresh(); drawStage(); } }, '换成' + (st.path === 'pro' ? '入门' : '工程'))) : null,
    p.fits ? null : h('p', { class: 'reply' }, '必学的部分每天要 ' + p.need + ' 分钟才排得下。你可以多花一点时间，也可以先学下面排好日子的几节，听直播课够用了，剩下的开课后再补。'),
    h('ol', { class: 'plan' }, p.units.filter((u) => u.done || u.date).map(row)), later.length ? h('details', {}, h('summary', {}, `其余 ${later.length} 节开课后再补`), h('ol', { class: 'plan' }, later.map(row))) : null],
  [h('span', { class: 'soft' }, done && !more ? '开放的都学完啦。下一节一开放，你再来就能接着上。' : '落下了也没关系，每次打开我都会重新排。'), more ? primary('学下一节：' + more.title, start(more)) : primary(done ? '回去看看刚学的这一节' : st.at ? '接着上课' : '开始上课', () => go('lesson'))]);
}

/* ---------------- 上课 ---------------- */
const runsOf = (b) => (b.want?.check ? { count: ui.ran || 0, changed: true, done: [].concat(b.want.check).every((t) => checkOf(t)?.ok) } : b.want && st.runs?.[b.want.exp]) || { count: 0 };
function vars(b) { return { ...(runsOf(b).vars || {}), guess: ui.guess || '' }; }
function drawStage() {
  if (view === 'intake') return intake(); if (view === 'plan') return plan(); if (view === 'record') return record(); if (view !== 'lesson') return;
  const b = beat(); if (!b) return;
  if (ui.extra || ui.drawing) return extra();
  if (st.guide) return guide();
  ({ guess, page, code, task, answer, write, path, submit, wrap, model })[b.type](b);
}
/** quiet：阿布正说着话切过去，别打断它 */
const jump = async (i, quiet) => { if (ui.wb && !(await ui.wb.save())) return; st.at = i; await post('at', { i }).catch(() => {}); if (!quiet) { hush(); await refresh(); return go('lesson'); } ui = {}; await refresh(); drawTop(); drawStage(); };
const forward = async () => { const i = st.at; if (ui.wb && !(await ui.wb.save())) return; await ui.saving; hush(); st.guide = null; if (i + 1 < st.unit.beats.length) { const r = await post('at', { i: i + 1 }).catch(() => ({})); st.at = i + 1; if (r.guide) { st.guide = r.guide; guideSay = r.lines; } } go('lesson'); };
const nav = (label, off, note) => [st.at ? h('button', { class: 'link', onclick: async () => { hush(); st.at--; await post('at', { i: st.at }).catch(() => {}); go('lesson'); } }, '上一步') : null, h('span', { class: 'soft' }, note || ''), primary(label, forward, off)];
async function enter() {
  if (view !== 'lesson') { if (view === 'plan') speak(st.plan?.fits === false ? ['时间有点紧，不过没关系。', '我把最重要的排在了前面。'] : ['我按你的时间排好了。', '每次学一节就好，不用赶。']); if (view === 'record') speak(over ? ['今天就到这儿，辛苦了。', online ? '这一页可以关掉，下次打开接着上。' : '这一页可以关掉，下次说一声「开始上课」就行。'] : ['这里记着你学会了什么，也记着我对你的了解。', '哪里不对，直接改掉。']); return; }
  const b = beat(); if (!b) return;
  if (st.guide) { speak(guideSay || [st.guide.ask || '我们接着刚才的来。']); guideSay = null; return; }
  const none = b.results && !hasResults(); // 换了电脑、还没跑过：上面没有结果，就不能说「放在上面了」
  const plain = b.say.map((s) => (online && b.prompt ? fill(s).replace(/复制过去/g, '看一遍') : fill(s))).map((s) => (none ? s.replace(/你(?:刚才的|跑出来的)结果我放在上面了(?:，照着它写|，写的时候可以看)?。/, '想想你前面跑出来的结果，照着它写。') : s));
  // 课程里按职业写好的比方，插在最后一句前面。不现编：编出来的常常不对
  const like = b.like?.[st.profile?.job];
  speak(like ? [...plain.slice(0, -1), fill(like), ...plain.slice(-1)] : plain);
}

function guess(b) {
  const pick = (o) => { ui.guess = o; post('event', { kind: 'guess', i: st.at, text: o }).catch(() => {}); ui.onAnswer = null; drawStage(); speak((b.after || []).map((s) => fill(s, vars(b)))); };
  ui.onAnswer = ui.guess ? null : pick;
  stage([h('div', { class: 'mid' }, h('h1', { class: 'big' }, fill(b.ask)), h('div', { class: 'opts' }, b.options.map((o) => h('button', { class: 'opt', 'aria-pressed': String(ui.guess === o), onclick: () => pick(o) }, o))), ui.guess && !b.options.includes(ui.guess) ? h('p', { class: 'reply' }, '你猜：' + ui.guess) : null)], nav(b.next, !ui.guess, ui.guess ? '' : '先猜一个，猜错也没关系'));
}
function page(b) {
  if (ui.frame) return;
  ui.frame = h('iframe', { src: pageUrl(b.page), title: b.title, sandbox: 'allow-scripts' });
  stage([h('h1', {}, fill(b.title)), ui.frame], nav(b.next));
}
async function code(b) {
  const key = b.file; if (ui.file?.file !== key) { ui.file = await post('file', { file: b.file }).catch((e) => ({ file: key, lines: [], error: e.message })); }
  if (beat() !== b || ui.extra) return;
  const n = ui.f ?? -1, f = b.focus[n], last = n >= b.focus.length - 1;
  const at = f ? ui.file.lines.findIndex((l) => l.includes(f.find)) : -1;
  const box = codeBox(ui.file.lines, at, f?.lines || 1);
  stage([h('h1', {}, fill(b.title)), h('div', { class: 'where' }, b.file + (f && at >= 0 ? '，第 ' + (at + 1) + ' 行' : '')), ui.file.error ? h('p', { class: 'reply' }, ui.file.error) : box],
    [n >= 0 ? h('button', { class: 'link', onclick: () => { ui.f = n - 1; drawStage(); if (ui.f >= 0) speak([b.focus[ui.f].say]); } }, '上一处') : null, h('span', { class: 'soft' }, n >= 0 ? '第 ' + (n + 1) + ' 处，一共 ' + b.focus.length + ' 处' : '这里先看，下一步就能改。'), ui.file.run ? h('button', { class: 'link', onclick: () => openFiles(b.file) }, '现在就改改看') : null,
      last ? primary(b.next, forward) : primary(n < 0 ? '指给我看' : '下一处', () => { ui.f = n + 1; drawStage(); speak([b.focus[ui.f].say]); })]);
}
function codeBox(lines, at, many = 1) {
  const box = h('div', { class: 'code', tabindex: 0, 'aria-label': '代码' }, lines.map((l, i) => h('div', { class: at >= 0 && i >= at && i < at + many ? 'hit' : '' }, h('span', {}, i + 1), h('span', {}, l || ' '))));
  if (at >= 0) requestAnimationFrame(() => { const d = box.children[at]; if (d) box.scrollTop = d.offsetTop - box.offsetTop - box.clientHeight / 2 + 20; if (d && small()) box.scrollIntoView({ block: 'end' }); });
  return box;
}
const act = (what, extra) => async (e) => { const btn = e.currentTarget; btn.disabled = true; try { const r = await post('act', { do: what, ...extra }); ui.note = r.note || ''; } catch (x) { ui.note = x.message; } btn.disabled = false; drawStage(); };

/* ---- 工作台：在大屏上直接改课程文件、运行。就是学员电脑上的那份文件，用别的编辑器改了这边也会更新 ---- */
const TOKEN = /(#.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\b(def|class|return|import|from|for|in|if|else|elif|while|print|as|with|None|True|False|raise|try|except|and|or|not)\b/g;
function paint(l, py) { if (!py) return [l || ' ']; const out = []; let i = 0; for (const m of l.matchAll(TOKEN)) { if (m.index > i) out.push(l.slice(i, m.index)); out.push(h('b', { class: m[1] ? 'c' : m[2] ? 's' : 'k' }, m[0])); i = m.index + m[0].length; } out.push(l.slice(i) || (i ? '' : ' ')); return out; }
function workbench({ file, find, run: canRun, list, input }) {
  const w = { file: '', text: '', hash: '', ro: false, dirty: false, saving: null, el: null };
  const back = h('div', { class: 'back', 'aria-hidden': 'true' }), ta = h('textarea', { ...tid('editor'), spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'soft' });
  const name = h('span', { class: 'where' }), state = h('span', { ...tid('save-state'), class: 'soft', role: 'status' }), out = h('pre', { ...tid('out'), class: 'out', tabindex: 0, 'aria-label': '运行结果', hidden: true }), side = h('nav', { ...tid('files'), class: 'files', 'aria-label': '项目文件', hidden: !list }), msg = h('div', { class: 'reply', hidden: true, role: 'status' });
  const runBtn = h('button', { ...tid('run'), class: 'btn2 run', type: 'button' }, '▶ 运行'), code = h('div', { class: 'edit' }, h('div', { class: 'sheet' }, back, ta));
  const arg = input === undefined ? null : h('input', { class: 'line', type: 'text', maxlength: 500, 'aria-label': input || '可以不写', placeholder: input }); let hot = -1;
  const draw = () => { const py = /\.py$/.test(w.file); back.replaceChildren(...ta.value.split('\n').map((l, i) => h('div', { class: i === hot ? 'hit' : '' }, h('i', {}, i + 1), h('span', {}, ...paint(l, py))))); };
  const say = (t, ...btns) => { msg.hidden = !t; msg.replaceChildren(t || '', ...btns); };
  const load = async (f, q) => { const r = await post('file', { file: f }); Object.assign(w, { file: f, hash: r.hash, ro: r.ro, dirty: false }); ta.value = r.text; ta.readOnly = r.ro; ta.setAttribute('aria-label', f); name.textContent = f + (r.ro ? '（只能看）' : ''); state.textContent = ''; runBtn.hidden = !r.run; hot = q ? r.text.split('\n').findIndex((l) => l.includes(q)) : -1; draw(); say(''); if (hot > 0) requestAnimationFrame(() => { const d = back.children[hot]; if (d) code.scrollTop = d.offsetTop - code.clientHeight / 2; }); side.querySelectorAll('button').forEach((b) => b.setAttribute('aria-current', String(b.dataset.file === f))); };
  let last = Promise.resolve(true);
  w.save = (force) => (last = last.catch(() => true).then(() => write1(force))); // 一次只存一份：自动保存还没回来就按了运行，不能自己跟自己冲突
  /** 不敢动代码的人：点一下，把那一行换成一个现成的例子 */
  w.swap = (q, line) => { const rows = ta.value.split('\n'), i = rows.findIndex((l) => l.startsWith(q)); if (i < 0 || ta.value.includes(line)) return; /* 已经换好了，再点不重复加 */ rows[i] = line; ta.value = rows.join('\n'); ta.dispatchEvent(new Event('input')); hot = i; draw(); const d = back.children[i]; if (d) code.scrollTop = d.offsetTop - code.clientHeight / 2; };
  /** JSON 文件：点一下，把其中几格换好。{soon} 是半小时以后的北京时间 */
  w.fill = (o) => { let j; try { j = JSON.parse(ta.value || '{}'); } catch (_) { return say('这个文件的格式现在读不出来，先看看是不是少了引号或逗号。'); }
    const soon = new Date(Date.now() + 8.5 * 3600e3).toISOString().slice(11, 16); Object.assign(j, JSON.parse(JSON.stringify(o).replaceAll('{soon}', soon)));
    ta.value = JSON.stringify(j, null, 1) + '\n'; ta.dispatchEvent(new Event('input')); hot = ta.value.split('\n').findIndex((l) => l.includes('"' + Object.keys(o)[0] + '"')); draw(); };
  const write1 = async (force) => {
    clearTimeout(w.saving); if (!w.dirty || w.ro) return true; const text = ta.value;
    try { const r = await post('save', { file: w.file, text, hash: w.hash, force: !!force });
      if (r.conflict) { state.textContent = '还没保存'; say('这个文件刚刚在别的地方也改过。用哪一份？ ', h('button', { class: 'link', type: 'button', onclick: () => load(w.file) }, '用那边的'), h('button', { class: 'link', type: 'button', onclick: () => w.save(true) }, '用我这里的')); return false; }
      w.hash = r.hash; w.dirty = ta.value !== text; state.textContent = '已保存'; say(''); return true;
    } catch (e) { state.textContent = '还没保存'; say(e.message); return false; }
  };
  w.changed = async (f) => { if (f === w.file && !w.dirty) { const top = code.scrollTop; await load(w.file).catch(() => {}); code.scrollTop = top; } };
  w.run = async () => {
    runBtn.disabled = true; runBtn.textContent = '正在运行…'; out.hidden = false; out.textContent = '';
    try { if (await w.save()) { const r = await post('act', { do: 'run', file: w.file, i: st.at, input: arg?.value }); ui.ran = (ui.ran || 0) + 1; if (r.ok && ui.done && beat().type === 'code') ui.done.textContent = '继续'; out.textContent = tidy(r.out) || '（没有输出）'; out.classList.toggle('bad', !r.ok); if (r.guide) { await w.save(); openGuide(r); speak(r.lines); return; } if (!r.ok) ask1('我运行 ' + w.file + ' 报错了，帮我看看是哪里不对。', r.out); else if (beat().want?.check) { await refresh().catch(() => {}); const c = [].concat(beat().want.check).map(checkOf).find((x) => x && !x.ok); if (c) speak(['跑好了，这一步还差一点。', c.hint]); } } } catch (e) { out.textContent = e.message; }
    runBtn.disabled = false; runBtn.textContent = '▶ 再运行一次'; if (!ui.extra) drawStage(); if (small()) out.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  ta.addEventListener('input', () => { w.dirty = true; hot = -1; draw(); state.textContent = '正在保存…'; clearTimeout(w.saving); w.saving = setTimeout(() => w.save(), 900); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Tab' && !e.shiftKey && /\.py$/.test(w.file) && !w.ro) { e.preventDefault(); ta.setRangeText('    ', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); } if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); w.save(); } });
  runBtn.onclick = w.run;
  const showFiles = async () => { side.hidden = false; const r = await post('files'); side.replaceChildren(...r.files.map((f) => h('button', { type: 'button', 'data-file': f.file, 'aria-current': String(f.file === w.file), onclick: async () => { if (await w.save()) load(f.file).catch((e) => say(e.message)); } }, f.title, f.title === f.file ? null : h('small', {}, f.file)))); };
  w.el = h('div', { class: 'bench' }, side, h('div', { class: 'pane' }, h('div', { class: 'bar1' }, name, state, online ? null : h('button', { class: 'link', type: 'button', onclick: () => post('act', { do: 'open', file: w.file }).then((r) => say(r.note), (e) => say(e.message)) }, '在文件夹里找到它'), arg ? null : runBtn), arg ? h('div', { class: 'field', style: 'max-width:none' }, arg, runBtn) : null, code, msg), out);
  load(file, find).catch((e) => say(e.message)); if (list) showFiles();
  return w;
}
/** 程序报错时，阿布先看一眼 */
function ask1(text, detail) { ui.extraText = detail; ask(text); }
async function openFiles(file) { ui.extra = { type: 'files', file: typeof file === 'string' ? file : '' }; ui.files = null; drawTop(); drawStage(); }

/* ---------------- 约高老师：先留微信、写好想聊什么，再打开 Calendly，由学员自己选时间、点确认 ---------------- */
async function openBook(quiet) {
  if (view !== 'lesson') { go('lesson'); hush(); } else if (!quiet) hush();
  ui = { extra: { type: 'book' }, bk: { step: 'load' } }; drawTop(); drawStage();
  try { const r = await post('booking'); if (ui.extra?.type !== 'book') return; ui.bk = { step: r.allowed ? 'form' : 'wait', ...r }; if (!quiet) speak(r.allowed ? ['好，我帮你约高老师。', '留个微信号，再看看我替你写的问题对不对。'] : ['你最近已经约过一次了。', '先把问题告诉我，我陪你一起看。']); } catch (e) { ui.bk = { step: 'error', error: e.message }; }
  drawStage();
}
function book(foot) {
  const k = ui.bk, title = h('h1', {}, '约高老师聊 30 分钟');
  if (k.step === 'load') return stage([title, h('p', { class: 'soft' }, '正在看你能约哪天…')], foot);
  if (k.step === 'error') return stage([title, h('p', { class: 'reply' }, k.error)], foot);
  if (k.step === 'wait') return stage([title, h('p', {}, '每 ' + k.days + ' 天可以约一次。下一次最早 ' + day(k.nextAt.slice(0, 10)) + '。'), h('p', {}, '现在卡住的地方，可以先跟我说，我陪你一起看。'), k.open?.id ? h('p', {}, h('button', { class: 'link', onclick: async (e) => { e.target.disabled = true; try { await post('booked', { id: k.open.id, cancelled: true }); openBook(true); } catch (x) { k.step = 'error'; k.error = x.message; drawStage(); } } }, '上次约的已经取消了')) : null], foot);
  if (k.step === 'done') return stage([h('div', { class: 'mid' }, h('h1', { class: 'big' }, '约好了'), h('p', {}, '确认邮件会发到你的邮箱，里面有会议链接。要改时间或取消，也从那封邮件里点。'))], foot);
  if (k.step === 'pick') { if (ui.cal) return; ui.cal = h('iframe', { src: k.url, title: '选一个时间', class: 'cal' }); return stage([h('h1', {}, '挑一个时间，点确认'), h('p', { class: 'soft' }, '时间按你电脑的时区显示。页面打不开的话，', h('a', { href: k.url, target: '_blank', rel: 'noopener noreferrer' }, '用新窗口打开'), '。'), ui.cal], [h('button', { class: 'link', onclick: booked }, '我已经约好了'), ...foot]); }
  const f = (id, label, v, attrs, help) => h('section', {}, h('label', { for: id }, h('h2', {}, label), help ? h('p', { class: 'soft' }, help) : null), Object.assign(h(attrs.rows ? 'textarea' : 'input', { id, class: attrs.rows ? 'area' : 'line', ...attrs }), { value: v }));
  const d = k.draft || {}, form = h('form', { class: 'forms', onsubmit: async (e) => { e.preventDefault(); const v = { name: form.querySelector('#bn').value, wechat: form.querySelector('#bw').value, note: form.querySelector('#bt').value }; k.draft = v; try { const r = await post('book', v); Object.assign(k, { step: 'pick', url: r.url, id: r.id }); speak(['挑一个你方便的时间，点确认就约好了。']); } catch (x) { k.msg = x.message; } drawStage(); } },
    f('bn', '你的名字', d.name || '', { type: 'text', maxlength: 60, required: true }), f('bw', '微信号', d.wechat || '', { type: 'text', maxlength: 60, required: true, autocomplete: 'off' }, '临时有变动时，高老师用它找你。只给高老师看。'), f('bt', '想聊什么', d.note || '', { rows: 3, maxlength: 500 }, '我先替你写了一句，改成你自己的话。高老师见你之前会先看。'),
    k.msg ? h('p', { class: 'reply', role: 'status' }, k.msg) : null, h('div', { class: 'acts' }, h('button', { class: 'btn2', type: 'submit', ...tid('book-next') }, '下一步，选时间')), h('p', { class: 'soft' }, '点下一步，名字、邮箱、微信号和这段话会填进预约页面。'));
  stage([title, form], foot);
}
async function booked() { const k = ui.bk; if (!k || k.step === 'done') return; k.step = 'done'; drawStage(); speak(['约好了。见面前你可以继续往下学。']); post('booked', { id: k.id }).catch(() => {}); }
addEventListener('message', (e) => { if (e.origin === 'https://calendly.com' && ui.cal && e.source === ui.cal.contentWindow && e.data?.event === 'calendly.event_scheduled') booked(); });

/** 命令行里为了对齐补的空格，在窄的地方会把一行拆成两行 */
const tidy = (t) => String(t || '').replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/(█) {2,}/g, '$1  ');
/* 别的几种动手：一条写好的命令、和程序对话、交给代码助手做、去别的网站做 */
function command(b) {
  const r = runsOf(b), done = b.want ? r.done : ui.ran > 0;
  if (!ui.cmd) {
    const input = b.input !== undefined ? h('input', { class: 'line', type: 'text', maxlength: 500, 'aria-label': b.input, placeholder: b.input }) : null, out = h('pre', { ...tid('out'), class: 'out', hidden: true, tabindex: 0, 'aria-label': '运行结果' }), btn = h('button', { ...tid('run'), class: 'btn2 run', type: 'submit' }, '▶ 运行');
    const go1 = async (e) => { e.preventDefault(); btn.disabled = true; btn.textContent = '正在运行…'; out.hidden = false; out.textContent = ''; try { const x = await post('act', { do: 'run', i: st.at, input: input?.value }); ui.ran = (ui.ran || 0) + 1; out.textContent = tidy(x.out) || '（没有输出）'; out.classList.toggle('bad', !x.ok); if (!x.ok) ask1('我运行这一步报错了，帮我看看。', x.out); } catch (x) { out.textContent = x.message; } btn.disabled = false; btn.textContent = '▶ 再运行一次'; drawStage(); };
    ui.cmd = [h('form', { class: 'field', style: 'max-width:none', onsubmit: go1 }, input, btn), out]; el.hint = h('p', { class: 'hint', role: 'status' }); stage([h('h1', {}, fill(b.title)), el.hint, ui.cmd], [el.foot = h('div', { class: 'foot2' })]);
  }
  tellHow(b, done, ui.ran ? 1 : 0);
}
/** 一直开着的程序（自己电脑上的网页）：启动、点开、停下 */
function serve(b) {
  if (!ui.term) {
    const out = h('pre', { ...tid('out'), class: 'out', tabindex: 0, 'aria-label': '运行结果', hidden: true }), url = h('div', { class: 'acts' }); ui.term = out; ui.over = true; el.hint = h('p', { class: 'hint', role: 'status' });
    const btn = h('button', { ...tid('run'), class: 'btn2 run', type: 'button', onclick: async () => { if (!ui.over) { await post('act', { do: 'stop' }).catch(() => {}); return ui.onLive({ end: true }); } out.textContent = ''; out.hidden = false; url.replaceChildren(); ui.link = ''; ui.over = false; btn.textContent = '停下'; await post('act', { do: 'talk', i: st.at }).catch((e) => { out.textContent = e.message; }); } }, '启动');
    ui.onLive = (m) => { if (m.out) { ui.ran = (ui.ran || 0) + 1; const u = /http:\/\/(?:127\.0\.0\.1|localhost):\d+[^\s，。]*/.exec(out.textContent); if (u && !ui.link) { ui.link = u[0]; viewUrl(u[0]).then((x) => { if (!ui.over) url.replaceChildren(h('a', { class: 'btn2', ...tid('open'), href: x, target: '_blank', rel: 'noopener noreferrer' }, online ? '打开你的网页' : '打开 ' + u[0])); }, (e) => { ui.link = ''; url.replaceChildren(h('p', { class: 'reply' }, e.message)); }); } } if (m.end) { ui.over = true; btn.textContent = '重新启动'; url.replaceChildren(); } drawStage(); };
    stage([h('h1', {}, fill(b.title)), el.hint, h('div', { class: 'acts' }, btn), url, out], [el.foot = h('div', { class: 'foot2' })]);
  }
  const how = fill((b.how || [])[0] || ''); el.hint.replaceChildren(h('i', {}), h('span', {}, how)); el.foot.replaceChildren(...nav(b.next, !ui.ran).filter(Boolean));
}
/** 学员自己的钥匙：只写进他电脑上的 .env。页面只知道填没填 */
function secrets(b) {
  const have = st.env || {}, done = b.env.some((x) => have[x.name]);
  if (!ui.sec) {
    ui.sec = true; const note = h('p', { class: 'reply', role: 'status', hidden: true }), box = {}, btn = h('button', { class: 'btn2', type: 'submit', ...tid('env-save') }, '存下');
    const form = h('form', { class: 'forms', autocomplete: 'off', onsubmit: async (e) => { e.preventDefault(); btn.disabled = true; try { await post('act', { do: 'env', i: st.at, values: Object.fromEntries(b.env.map((x) => [x.name, box[x.name].value])) }); for (const x of b.env) box[x.name].value = ''; note.textContent = '存好了。'; await refresh(); drawStage(); } catch (x) { note.textContent = x.message; } note.hidden = false; btn.disabled = false; } },
      b.env.map((x) => h('section', {}, h('label', { for: 'e-' + x.name }, h('h2', {}, x.title), ui['s-' + x.name] = h('small', { class: 'soft' })), box[x.name] = h('input', { class: 'line', id: 'e-' + x.name, type: x.name === 'MAIL_TO' ? 'email' : 'password', autocomplete: 'off', maxlength: 1000 }))), h('div', { class: 'acts' }, btn), note);
    el.hint = h('p', { class: 'hint', role: 'status' }); if (b.file) ui.wb = workbench({ file: b.file }); stage([h('h1', {}, fill(b.title)), el.hint, form, ui.wb ? h('details', {}, h('summary', {}, '看一步一步的说明'), ui.wb.el) : null], [el.foot = h('div', { class: 'foot2' })]);
  }
  for (const x of b.env) ui['s-' + x.name].textContent = have[x.name] ? '已经填好了，要换就重新填一次。' : '';
  el.hint.replaceChildren(h('i', { class: done ? 'ok' : '' }), h('span', {}, fill((b.how || [])[0] || ''))); el.foot.replaceChildren(...nav(b.next, !done).filter(Boolean));
}
function tellHow(b, done, n) { const how = b.how || []; el.hint.replaceChildren(h('i', { class: done ? 'ok' : '' }), h('span', {}, done ? '好了，这一步完成。' : fill(how[Math.min(n, how.length - 1)] || ''), !done && (n || ui.checked) ? lackOf(b) : null)); el.foot.replaceChildren(...nav(b.next, !done).filter(Boolean)); if (done && ui.was === false && b.done) speak(b.done.map((s) => fill(s, vars(b)))); ui.was = !!done; }
function chatWith(b) {
  if (!ui.term) {
    const out = h('pre', { ...tid('out'), class: 'out term', tabindex: 0, 'aria-label': '对话', 'aria-live': 'polite' }), input = h('input', { type: 'text', class: 'line', 'aria-label': '对它说', placeholder: '对它说点什么，按回车', maxlength: 1000, autocomplete: 'off' });
    const begin = () => { out.textContent = ''; ui.over = false; post('act', { do: 'talk', i: st.at }).catch((e) => { out.textContent = e.message; }); };
    const send = (e) => { e.preventDefault(); const t = input.value.trim(); if (!t) return; input.value = ''; out.append(t + '\n'); ui.ran = (ui.ran || 0) + 1; post('act', { do: 'type', text: t }).catch((x) => out.append(x.message + '\n')); };
    ui.term = out; el.hint = h('p', { class: 'hint', role: 'status' });
    stage([h('h1', {}, fill(b.title)), el.hint, out, h('form', { class: 'field', style: 'max-width:none', onsubmit: send }, input, h('button', { ...tid('run'), class: 'btn2', type: 'submit' }, '发给它'), h('button', { class: 'link', type: 'button', onclick: begin }, '重新开始'))], [el.foot = h('div', { class: 'foot2' })]); begin(); input.focus();
  }
  tellHow(b, b.want ? runsOf(b).done : ui.ran > 0, ui.ran ? 1 : 0);
}
/** 在线课堂没有学员自己的代码助手：这段话直接交给沙箱里的 Claude Code，能改、能接着说 */
/** 要交给代码助手的那段话。上一步刚说好的，直接带进来 */
const promptOf = (b) => (b.prompt_said && st.said ? b.prompt_said.replace('{said}', () => st.said) : fill(b.prompt));
function agentStep(b) {
  const done = b.want ? runsOf(b).done : ui.ran > 0, bySelf = /wrangler/.test(b.prompt) && /login|登录/.test(b.prompt);
  if (bySelf) return stage([h('h1', {}, fill(b.title)), h('p', { class: 'reply', ...tid('local-only') }, '这一步要在你自己的电脑上登录 Cloudflare，在线课堂做不了。你的代码和进度都在账号里，在电脑上打开课堂，会从这一步接着来。')], [h('span', { class: 'soft' }), h('button', { class: 'btn2', onclick: forward }, '先看后面的')]);
  if (!ui.term) {
    const out = h('pre', { ...tid('out'), class: 'out', tabindex: 0, 'aria-label': 'Claude Code 做了什么', 'aria-live': 'polite', hidden: true }), box = h('textarea', { ...tid('prompt'), class: 'area', rows: 6, maxlength: 6000, 'aria-label': '交给 Claude Code 的话' }), note = h('p', { class: 'reply', role: 'status', hidden: true }); box.value = promptOf(b);
    const say = (t) => { note.hidden = !t; note.textContent = t || ''; }, stop = h('button', { class: 'link', type: 'button', hidden: true, onclick: () => post('act', { do: 'stop' }).catch(() => {}) }, '停下');
    const btn = h('button', { ...tid('run'), class: 'btn2 run', type: 'button', onclick: async () => { const text = box.value.trim(); if (!text) return say('先写一句再发。'); if (!ui.more && /【[^】]*】/.test(text) && !ui.warned) { ui.warned = true; return say('还有【】没换成你自己的话。补上再发效果更好；就这样发的话，再点一次。'); } say(''); btn.disabled = true; btn.textContent = 'Claude Code 正在做…'; stop.hidden = false; out.hidden = false; if (ui.more) out.append('\n\n你：' + text + '\n\n'); ui.over = false; try { await post('act', { do: 'agent', i: st.at, text, more: !!ui.more }); } catch (e) { say(e.message); ui.onLive({ end: true, bad: true }); } } }, '交给 Claude Code');
    ui.term = out; ui.onLive = async (m) => { out.scrollTop = out.scrollHeight; if (!m.end) return; ui.over = true; stop.hidden = true; btn.disabled = false; btn.textContent = ui.more || !m.bad ? '接着跟它说' : '再试一次'; if (m.bad) return; ui.ran = (ui.ran || 0) + 1; if (!ui.more) { ui.more = true; box.value = ''; box.rows = 2; box.style.minHeight = '84px'; box.before(out); box.placeholder = '还要改什么，接着跟它说'; } await refresh().catch(() => {}); ui.checked = true; if (view !== 'lesson' || ui.extra) return; drawStage(); if (!(b.done || []).length) speak(['它做完了。看看它说了什么，不对就接着跟它说。']); out.scrollIntoView({ block: 'nearest' }); };
    el.hint = h('p', { class: 'hint', role: 'status' }); stage([h('h1', {}, fill(b.title)), el.hint, box, h('div', { class: 'acts' }, btn, stop, h('button', { class: 'link', type: 'button', onclick: () => openFiles(b.file) }, '看它改了什么'), b.want ? recheck('检查一下') : null), note, out], [el.foot = h('div', { class: 'foot2' })]);
  }
  tellHow(b, done, 0); if (!done) el.hint.lastChild.firstChild.textContent = ui.ran ? '看看它做得对不对。不对就接着跟它说。' : fill((b.how || [])[0] || '看一遍这段话，想改就改，再点「交给 Claude Code」。').replace(/粘贴(?:到 Claude Code 里(?:发出去)?|过去)/, '点「交给 Claude Code」');
}
function handOver(b) {
  if (online && b.prompt) return agentStep(b);
  const done = b.want ? runsOf(b).done : true;
  if (!ui.hand) {
    const text = b.prompt ? promptOf(b) : '', copy = text ? h('button', { class: 'btn2', type: 'button', onclick: async (e) => { const x = e.currentTarget; try { await navigator.clipboard.writeText(text); x.textContent = '复制好了'; } catch { getSelection().selectAllChildren(box); x.textContent = '已经选中，按 Ctrl/⌘ + C'; } } }, '复制这段话') : null, box = text ? h('pre', { class: 'out', ...tid('prompt') }, text) : null;
    const url = b.link && /^https:\/\//.test(b.link) ? h('a', { class: 'btn2', href: b.link, target: '_blank', rel: 'noopener noreferrer' }, '打开 ' + new URL(b.link).host) : null;
    ui.hand = true; el.hint = h('p', { class: 'hint', role: 'status' }); stage([h('h1', {}, fill(b.title)), el.hint, box, h('div', { class: 'acts' }, copy, url, b.want ? h('button', { ...tid('check'), class: 'btn2', type: 'button', onclick: () => post('act', { do: 'check' }).then(refresh).then(() => { ui.checked = true; drawStage(); }) }, '做完了，检查一下') : null), text ? h('p', { class: 'soft' }, '把它粘给你的代码助手。课程文件夹：' + st.folder) : null], [el.foot = h('div', { class: 'foot2' })]);
  }
  tellHow(b.want ? b : { ...b, next: b.next || '我做完了' }, done, 0); if (!b.want) el.hint.replaceChildren(h('i', {}), h('span', {}, fill((b.how || [])[0] || '')));
}
/** 给学员自己的智能体接上模型：默认用 OpenLabs 发的，也可以填自己的 */
function model(b) {
  const save = async (v) => { ui.busy = true; ui.note = ''; drawStage(); try { await post('act', { do: 'llm', ...v }); ui.linked = true; await refresh(); } catch (e) { ui.note = e.message; } ui.busy = false; drawStage(); }, ok = ui.linked;
  stage([h('h1', {}, fill(b.title || '给你的智能体接上模型')), ok ? h('div', { class: 'seen ok', role: 'status' }, h('i', {}), h('span', {}, '连上了。地址和 key 存在课程文件夹的 .env 里，不要发给别人。')) : null,
    h('div', { class: 'two' }, h('button', { class: 'pick', disabled: !!ui.busy, 'aria-pressed': String(!ui.ownLlm), ...tid('llm-openlabs'), onclick: () => { ui.ownLlm = false; save({}); } }, h('b', {}, '用 OpenLabs 发给你的'), '点一下就好，不用另外注册。'), h('button', { class: 'pick', 'aria-pressed': String(!!ui.ownLlm), onclick: () => { ui.ownLlm = true; drawStage(); } }, h('b', {}, '用我自己的'), '填支持 OpenAI 格式的地址和 key。')),
    ui.ownLlm ? h('form', { class: 'forms', onsubmit: (e) => { e.preventDefault(); const f = e.target; save({ own: true, baseUrl: f.u.value, model: f.m.value, key: f.k.value }); } }, h('input', { class: 'line', name: 'u', value: 'https://api.deepseek.com', 'aria-label': '模型地址' }), h('input', { class: 'line', name: 'm', placeholder: '模型名', 'aria-label': '模型名' }), h('input', { class: 'line', name: 'k', type: 'password', placeholder: 'key', 'aria-label': 'key', autocomplete: 'off' }), h('div', { class: 'acts' }, h('button', { class: 'btn2', type: 'submit', disabled: !!ui.busy }, '存下，试一下'))) : null,
    ui.busy ? h('p', { class: 'soft', role: 'status' }, '正在试着连一下…') : null, ui.note ? h('p', { class: 'reply', role: 'status' }, ui.note) : null], nav(b.next, !ok && !st.llm));
}

function task(b) {
  if (b.twice) return twice(b); if (b.serve) return serve(b); if (b.env) return secrets(b); if (b.chat) return chatWith(b); if (b.cmd && !b.file) return command(b); if (b.prompt || b.link || !b.file) return handOver(b);
  const r = b.want ? runsOf(b) : { count: ui.ran || 0, changed: true, done: b.run || b.cmd ? ui.ran > 0 : true, free: !b.run && !b.cmd };
  if (r.done && ui.was === false && b.done) speak(b.done.map((s) => fill(s, vars(b))));
  ui.was = !!r.done;
  const tell = r.free ? fill(b.how[0]) : r.done ? '好了，这一步完成。' : r.count && !b.want?.check ? '跑了 ' + r.count + ' 次。' + (r.changed ? '再跑一次就好。' : '现在换成你自己的，再跑一遍。') : '';
  const how = b.how[Math.min(r.count ? 1 : 0, b.how.length - 1)];
  if (!ui.wb) { ui.wb = workbench({ file: b.file, find: b.find, run: true, input: b.input }); el.hint = h('p', { class: 'hint', role: 'status' }); stage([h('h1', {}, fill(b.title)), el.hint, ui.wb.el], [el.foot = h('div', { class: 'foot2' })]); }
  const still = b.want?.check && !b.run && !b.cmd; // 只写不运行的一步：靠检查才知道对不对
  el.hint.replaceChildren(h('i', { class: r.done && !r.free ? 'ok' : '' }), h('span', {}, r.done ? tell : tell + how, !r.done && (still || r.count) ? lackOf(b) : null, !r.done && still ? recheck('再检查一次') : null, b.try && (b.want ? !r.done && (r.count || !b.run || b.want.check) : true) ? h('span', { class: 'try' }, '不想自己写？点一个替你换好：', b.try.map((t) => h('button', { class: 'opt', type: 'button', onclick: () => (t.set ? ui.wb.fill(t.set) : ui.wb.swap(t.find || b.find, t.line)) }, t.name))) : null)); el.foot.replaceChildren(...nav(b.next, !r.done).filter(Boolean));
}
/** 同一个问题，问真的 AI 两遍：两次都是全新的对话 */
function twice(b) {
  const t = ui.twice || st.twice, box = h('input', { type: 'text', maxlength: 200, 'aria-label': '你的问题', placeholder: b.input || '比如：给我三个提高工作效率的办法', value: t?.q || '' });
  const send = async (q) => { q = (q || '').trim(); if (!q || ui.busy) return; ui.busy = true; ui.twice = { q }; drawStage(); try { ui.twice = await post('twice', { q }); } catch (e) { ui.twice = { q, err: e.message }; } ui.busy = false; drawStage(); if (ui.twice.a) speak(b.after); };
  stage([h('h1', {}, fill(b.title)), h('form', { class: 'field', style: 'max-width:none', onsubmit: (e) => { e.preventDefault(); send(box.value); } }, box, h('button', { class: 'btn2', type: 'submit', disabled: !!ui.busy }, ui.busy ? '正在问…' : '问两遍')),
    t?.err ? h('p', { class: 'reply' }, t.err) : null, t?.a ? h('div', { class: 'vs' }, h('section', {}, h('h2', {}, '第一次'), h('p', { class: 'pre' }, t.a)), h('section', {}, h('h2', {}, '第二次'), h('p', { class: 'pre' }, t.b))) : ui.busy ? h('p', { class: 'soft' }, '两次都是全新的对话，它不知道自己已经答过一遍。') : null], nav(b.next, !t?.a && !t?.err));
}
function answer(b) {
  const send = async (text) => {
    text = text.trim(); if (!text || ui.busy) return; ui.busy = true; ui.mine = text; hush(); const mine = run; face.thinking = true; talk = { you: text, lines: [], now: -1, live: false }; drawTalk(); drawStage();
    let r; try { r = await post('answer', { i: st.at, text }); } catch (e) { r = { ok: null, lines: [e.message] }; }
    if (mine !== run) return; face.thinking = false; ui.busy = false; ui.ok = r.ok; ui.tries = (ui.tries || 0) + 1; ui.hint = r.lines.map((s) => s.replace(EMO, '')).join(''); if (r.guide) st.guide = r.guide; speak(r.lines, { you: text }); drawStage();
  };
  ui.onAnswer = ui.ok ? null : send;
  const area = h('textarea', { class: 'area', 'aria-label': '你的回答', placeholder: '写一两句就好。也可以点' + (small() ? '下面' : '左边') + '的「说话」，直接说给我听。', oninput: (e) => { ui.mine = e.target.value; } }); area.value = ui.mine || '';
  stage([h('div', { class: 'mid', style: 'width:100%' }, h('h1', { class: 'big' }, fill(b.ask)), area, h('div', { class: 'acts' }, h('button', { class: 'btn2', disabled: !!ui.busy, onclick: () => send(area.value) }, ui.busy ? '阿布在看…' : ui.tries ? '改好了，再看看' : '说给阿布听')), ui.hint ? h('p', { class: 'reply', role: 'status' }, ui.hint) : null)],
    nav(b.next, !ui.tries, ui.tries && !ui.ok ? '想再试一次也行，想往下走也行' : ''));
}
/* ---- 答不上来时的引导：一次一个小问题，配一张图。随时能「直接告诉我」或者先往下走 ---- */
let guideSay = null;
function openGuide(m) { st.guide = m.guide; ui = {}; drawTop(); drawStage(); }
/** 图里还没想通的那几块先盖住，想通一步露出一块 */
function guidePic(p) {
  const top = Math.max(1, ...p.items.map((x) => x.v || 0));
  if (p.kind === 'bars') return h('ul', { class: 'gbars' }, p.items.map((x) => h('li', { class: x.hidden ? 'hid' : '' }, h('span', {}, x.hidden ? '？' : x.n), h('i', { style: 'width:' + (x.hidden ? 12 : Math.round((x.v / top) * 100)) + '%' }), h('b', {}, x.hidden ? '' : x.t || ''))));
  if (p.kind === 'strip') return h('div', { class: 'gstrip' }, p.items.map((x) => h('span', { class: x.hidden ? 'hid' : x.out ? 'out' : 'in' }, x.hidden ? '？' : x.n, !x.hidden && x.t ? h('small', {}, x.t) : null)));
  return h('ol', { class: p.kind === 'cols' ? 'gcols' : 'gflow' }, p.items.map((x) => h('li', { class: x.hidden ? 'hid' : '' }, h('b', {}, x.hidden ? '？' : x.n), !x.hidden && x.t ? [].concat(x.t).map((t) => h('span', {}, t)) : null)));
}
function guide() {
  const g = st.guide, over = g.stage === 'end', own = g.stage === 'own';
  const send = async (body, you) => {
    if (ui.busy) return; ui.busy = true; hush(); const mine = run; face.thinking = true; talk = { you: you || '', lines: [], now: -1, live: false }; drawTalk(); drawStage();
    let r; try { r = await post('guide', body); } catch (e) { r = { guide: st.guide, lines: [e.message] }; }
    ui.busy = false; if (mine !== run) return; face.thinking = false; if (r.guide?.ask !== g.ask) ui.gtext = ''; st.guide = r.guide; if (!r.guide) return leave(); speak(r.lines, { you }); drawStage(); if (r.guide.stage === 'end') refresh().catch(() => {});
  };
  const leave = () => { st.guide = null; if (g.from === 'answer') return forward(); if (g.from === 'review') return go('lesson'); hush(); ui = {}; drawTop(); drawStage(); };
  const close = async (what) => { await post('guide', { do: what }).catch(() => {}); leave(); };
  ui.onAnswer = over ? null : (t) => send({ text: t }, t);
  const area = own ? h('textarea', { class: 'area', 'aria-label': '你的回答', placeholder: '写一两句就好。也可以点左边的「说话」，直接说给我听。', oninput: (e) => { ui.gtext = e.target.value; } }) : null; if (area) area.value = ui.gtext || '';
  stage([h('div', { class: 'mid guide', ...tid('guide') }, h('p', { class: 'soft' }, g.stage === 'review' ? '回头看一眼' : '一步一步想：' + g.title), g.pic ? guidePic(g.pic) : null,
    g.tell.length ? h('div', { class: 'reply' }, g.tell.map((t) => h('p', {}, t))) : null,
    over ? h('h1', {}, ['told', 'left'].includes(g.end) ? (g.review ? '这一点记在学习记录里了。' : '先记到这儿，过一会儿我再问你一次。') : g.end === 'kept' ? '还记得，很好。' : g.end === 'open' ? '先往下走。' : '你自己想出来了。') : h('h1', { class: 'big' }, fill(g.ask)),
    over ? null : own ? [area, h('div', { class: 'acts' }, h('button', { class: 'btn2', disabled: !!ui.busy, onclick: () => { if (area.value.trim()) send({ text: area.value }, area.value); } }, ui.busy ? '阿布在看…' : '说给阿布听'))]
      : h('div', { class: 'opts' }, g.options.map((o, n) => h('button', { class: 'opt', disabled: !!ui.busy || g.tried.includes(o), onclick: () => send({ n }, o) }, o))))],
  over ? [h('span', { class: 'soft' }), primary(g.from === 'answer' || g.from === 'review' ? '继续' : '回到课上', () => close('close'))]
    : [h('button', { ...tid('guide-skip'), class: 'link', onclick: () => close('leave') }, '先往下走'), h('span', { class: 'soft' }, own ? '写一两句，或者说给我听。' : '点一个，或者说给我听。'), h('button', { ...tid('guide-tell'), class: 'btn2', disabled: !!ui.busy, onclick: () => send({ do: 'tell' }, '直接告诉我') }, '直接告诉我')]);
}
const checkOf = (title) => (st.checks || []).find((c) => c.title === title);
/** 这一步的检查没过时，差在哪 */
const lackOf = (b) => { const c = b.want?.check && [].concat(b.want.check).map(checkOf).find((x) => x && !x.ok); return c && c.hint ? h('span', { class: 'lack', ...tid('lack') }, '还差一点：' + c.hint) : null; };
const recheck = (text) => h('button', { ...tid('check'), class: 'opt', type: 'button', onclick: async (e) => { const x = e.currentTarget; if (ui.wb && !(await ui.wb.save())) return; x.disabled = true; x.textContent = '正在检查…'; const r = await post('act', { do: 'check' }).catch(() => ({})); if (r.guide) { openGuide(r); speak(r.lines); return; } ui.checked = true; await refresh().catch(() => {}); drawStage(); } }, text);
function write(b) {
  const setStatus = () => { const c = b.check ? checkOf(b.check) : { ok: !!el.full }; el.seen.className = 'seen' + (c?.ok ? ' ok' : ''); el.seen.replaceChildren(h('i', {}), h('span', {}, ui.err || (c?.ok ? '写完整了。' : ui.typed && c?.hint ? '还差一点：' + c.hint : '还没写完，慢慢来。写的内容会自动保存。'))); const next = el.foot.querySelector('[data-testid=ama-next]'); if (next) next.disabled = !c?.ok; else el.foot.replaceChildren(...nav(b.next, !c?.ok).filter(Boolean)); /* 不重画按钮：正要点下去的那一下不会丢 */
    if (c?.ok && ui.lacking) { ui.lacking = false; speak(['这样就写完整了，点「继续」往下走。']); } };
  if (ui.form) return setStatus();
  ui.form = true; el.seen = h('div', { class: 'seen', role: 'status' }); el.foot = h('div', { class: 'foot2' });
  const vals = {}; let t = null, filled = () => {};
  const save = () => (ui.saving = save1()); let t1 = false; // 点「继续」时要等这一次存完，不然刷新回来的还是上一步
  const save1 = async () => { clearTimeout(t); t1 = false; try { await post('form', { i: st.at, values: vals }); ui.err = ''; filled(); await refresh(); } catch (e) { ui.err = e.message; } if (beat() === b || beat()?.title === b.title) setStatus(); };
  const later = () => { clearTimeout(t); t1 = true; t = setTimeout(save, 900); };
  const look = h('button', { class: 'btn2', onclick: async () => { look.disabled = true; look.textContent = '阿布在看…'; await save(); hush(); const mine = run; face.thinking = true; talk = { you: '', lines: [], now: -1, live: false }; drawTalk(); let r; try { r = await post('review', { i: st.at }); } catch (e) { r = { lines: [e.message] }; } look.disabled = false; look.textContent = '让阿布看看'; if (mine !== run) return; face.thinking = false; speak(r.lines); await refresh(); if (r.guide) return openGuide(r); ui.lacking = b.check ? !checkOf(b.check)?.ok : !el.full; setStatus(); } }, '让阿布看看');
  const holder = h('div', { class: 'forms' }, h('p', { class: 'soft' }, '正在打开…'));
  stage([h('h1', {}, fill(b.title)), b.results && hasResults() ? (st.unit.id === 'next-word' ? h('p', { class: 'reply' }, results()) : h('details', {}, h('summary', {}, '看刚才运行的结果'), h('pre', { class: 'out' }, Object.values(st.tails).pop()))) : null, holder, h('div', { class: 'acts' }, look), el.seen], [el.foot]); setStatus();
  const full = (v) => { el.full = b.form.every((f, n) => (vals[n] ?? v[n] ?? '').trim().length >= 10 || (f.options && (vals[n] ?? v[n]))); }; // 没有对应检查的一段：每格都写了就能往下
  post('form', { i: st.at }).then((r) => { filled = () => full(r.values); filled(); holder.replaceChildren(...b.form.map((f, n) => { const v = r.values[n] || '';
    if (f.options) { const row = h('div', { class: 'opts', role: 'group', 'aria-label': f.title }, f.options.map((o) => h('button', { class: 'opt', type: 'button', 'aria-pressed': String(o === v), onclick: (e) => { row.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === e.currentTarget))); vals[n] = o; save(); } }, o))); return h('section', {}, h('h2', {}, f.title), row); }
    const id = 'f' + n, a = h('textarea', { class: 'area', id, rows: 3, oninput: () => { vals[n] = a.value; ui.typed = true; later(); }, onblur: () => { if (t1) save(); } }); a.value = v; return h('section', {}, h('label', { for: id }, h('h2', {}, f.title), f.tip || f.help ? h('p', { class: 'soft' }, (f.tip || f.help) + (f.list ? ' 一行写一条。' : '')) : null), a); })); setStatus(); }, (e) => holder.replaceChildren(h('p', { class: 'reply' }, e.message)));
}
/** 写记录时，把刚才的实验结果放在手边，不用回去翻 */
const hasResults = () => (st.unit.id === 'next-word' ? !!(st.runs?.exp2?.vars?.prompt || st.runs?.exp3?.vars?.city || st.twice?.a) : Object.keys(st.tails || {}).length > 0);
function results() { const k = st.runs?.exp2?.vars?.kinds, p = st.runs?.exp2?.vars?.prompt, c = st.runs?.exp3?.vars?.city, t = st.twice; return ['你刚才的结果：', p ? '句子「' + p + '」，' : '', k ? k + '。' : '', c ? '只看得见 1 个词时，它说小林在' + c + '。' : '', t?.a ? '你问了两遍「' + t.q + '」，第一次开头是「' + t.a.slice(0, 40) + '…」，第二次开头是「' + t.b.slice(0, 40) + '…」。' : ''].join(''); }
function path(b) {
  const guess = /经常/.test(st.profile?.coding || '') ? 'pro' : 'basic';
  const pick = (p) => async () => { await post('path', { path: p }).catch(() => {}); await refresh(); drawStage(); };
  stage([h('h1', {}, fill(b.title)), h('div', { class: 'two' }, h('button', { class: 'pick', 'aria-pressed': String(st.path === 'basic'), onclick: pick('basic') }, h('b', {}, '入门'), '不用会编程。代码由 AI 来写，你负责出题和验收。'), h('button', { class: 'pick', 'aria-pressed': String(st.path === 'pro'), onclick: pick('pro') }, h('b', {}, '工程'), '你写过程序。核心的代码自己写，要通过测试。')),
    h('p', { class: 'reply' }, st.profile ? '你说自己' + (guess === 'pro' ? '经常写代码，我建议选工程。' : '「' + st.profile.coding + '」写过代码，我建议选入门。') : '拿不准就选入门。')], nav(b.next, !st.path));
}
function submit(b) {
  const list = st.checks, left = (list || []).filter((c) => !c.ok && !/加题/.test(c.title)).length, s = st.submit;
  const go1 = async () => { ui.busy = true; drawStage(); try { const r = await post('act', { do: 'submit' }); ui.note = r.note || ''; } catch (e) { ui.note = e.message; } ui.busy = false; drawStage(); };
  if (!list && !ui.checking) { ui.checking = true; post('act', { do: 'check' }).then(refresh).then(() => { ui.checking = false; drawStage(); }, (e) => { ui.note = e.message; }); }
  stage([h('h1', {}, fill(b.title)), list ? h('ul', { class: 'checks' }, list.map((c) => h('li', {}, h('span', { class: c.ok ? 'yes' : 'no', 'aria-label': c.ok ? '好了' : '还没好' }, c.ok ? '✓' : '·'), h('span', {}, c.title, c.ok || !c.hint ? null : h('small', {}, c.hint))))) : h('p', { class: 'soft' }, '正在检查…'),
    st.checkError ? h('p', { class: 'reply' }, st.checkError) : null, h('div', { class: 'acts' }, h('button', { ...tid('check'), class: 'btn2', onclick: () => post('act', { do: 'check' }).then(refresh).then(drawStage) }, '再检查一次'), h('button', { ...tid('submit'), class: 'btn2', disabled: !!ui.busy || !list || !st.signedIn || s?.status === 'grading', onclick: go1 }, ui.busy ? '正在交…' : s ? '再交一次' : left ? '还差 ' + left + ' 项，先交也行' : '交作业')),
    ui.note ? h('p', { class: 'reply', role: 'status' }, ui.note) : null,
    s ? h('div', { class: 'seen' + (s.status === 'grading' ? '' : ' ok'), role: 'status' }, h('i', {}), h('span', {}, s.status === 'grading' ? '交上去了，正在批改，大约一分钟。' : s.score === null || s.score === undefined ? '批改没有完成，可以再交一次。' : (s.old ? '你以前交过一次：' : '批改好了：') + s.score + ' 分（满分 ' + (s.max || 10) + ' 分）。' + (s.old ? '这次改过的话，再交一次就会重新批。' : ''))) : null, s?.feedback ? h('details', {}, h('summary', {}, '看评语'), h('p', { class: 'pre' }, plainText(s.feedback))) : null], nav(b.next, !s));
}
/** 评语是 Markdown 写的：标题和加粗去掉，表格一行变成一句 */
const plainText = (t) => t.split('\n').filter((l) => !/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/.test(l)).map((l) => (/^\s*\|.*\|\s*$/.test(l) ? l.trim().slice(1, -1).split('|').map((c) => c.trim()).filter(Boolean).join('，') : l)).filter((l) => !/^项目，得分/.test(l)).join('\n').replace(/^#+ */gm, '').replace(/\*\*/g, '').replace(/\n{3,}/g, '\n\n');
const WORD = { done: '会了', said: '聊到过', review: '要复习' };
const pointList = () => h('ul', { class: 'points' }, (st.unit?.points || []).map((p) => { const x = st.points?.[p.id]; return h('li', {}, h('span', {}, p.name), h('span', { class: 'tag ' + (x?.s || '') }, WORD[x?.s] || '还没学'), x?.why ? h('small', {}, x.why) : null); }));
let over = false; // 这一节刚刚上完
function wrap(b) { stage([h('h1', {}, fill(b.title)), pointList(), h('p', { class: 'soft' }, '「会了」要有做出来的东西作证；只在聊天里说过的，记成「聊到过」。')], [h('span', { class: 'soft' }), primary(b.next, () => { post('finish', {}).then(refresh).catch(() => {}).then(() => { over = true; go('record'); }); })]); }

/* ---------------- 临时画的讲解、临时投的代码 ---------------- */
function extra() {
  const x = ui.extra, back = [h('span', { class: 'soft' }, x?.type === 'draw' ? '这是我现场画的，可能有不准的地方。' : ''), primary('回到课上', () => { ui.extra = null; ui.frame = null; ui.wb = null; ui.form = null; drawStage(); }, ui.drawing)];
  if (x?.type === 'book') return book([h('span', { class: 'soft' }), primary('回到课上', () => go('lesson'))]);
  if (x?.type === 'files') { if (!ui.files) { ui.files = workbench({ file: x.file || beat().file || st.unit.beats.find((b) => b.file).file, list: true }); stage([h('h1', {}, '项目文件'), h('p', { class: 'soft' }, online ? '改了会自动保存，也会存到你的账号里。在自己电脑上打开课堂，接着用同一份。' : '这些就是你电脑上的文件，改了会自动保存。文件夹在 ' + st.folder + ''), ui.files.el], [h('span', { class: 'soft' }), ui.done = primary('回到课上', async () => { await ui.files.save(); if (ui.done.textContent === '继续') { ui.extra = null; ui.files = null; return forward(); } ui.extra = null; ui.files = null; ui.frame = null; ui.wb = null; ui.form = null; drawTop(); drawStage(); })]); } return; }
  if (ui.drawing) return stage([h('div', { class: 'mid' }, h('h1', { class: 'big' }, '我画给你看，稍等几秒…'))], back);
  if (x.type === 'code') return stage([h('h1', {}, x.title || '我们来看这几行'), h('div', { class: 'where' }, x.file + (x.at >= 0 ? '，第 ' + (x.at + 1) + ' 行' : '')), codeBox(x.lines, x.at, x.many)], back);
  const i = (ui.k ??= 0), set = (n) => { ui.k = n; drawStage(); };
  let body;
  if (x.kind === 'compare') body = h('div', { class: 'vs' }, x.items.slice(0, 2).map((s) => h('section', {}, h('h2', {}, s.name), h('ul', {}, s.text.split(/\n|\uff1b|;/).filter(Boolean).map((t) => h('li', {}, t))))));
  else if (x.kind === 'scale') body = h('div', { class: 'stop' }, h('input', { type: 'range', min: 0, max: x.items.length - 1, step: 1, value: i, 'aria-label': x.title, oninput: (e) => { ui.k = Number(e.target.value); const s = x.items[ui.k]; el.sn.textContent = s.name; el.sx.textContent = s.text; } }), el.sn = h('h2', {}, x.items[i].name), el.sx = h('p', { class: 'reply', style: 'margin-top:12px' }, x.items[i].text));
  else body = [h('div', { class: 'flow' }, x.items.map((s, n) => h('button', { 'aria-pressed': String(n === i), onclick: () => set(n) }, n + 1 + '. ' + s.name))), h('p', { class: 'reply' }, x.items[i].text), h('div', { class: 'acts' }, h('button', { class: 'btn2', disabled: i >= x.items.length - 1, onclick: () => set(i + 1) }, '下一步'))];
  stage([h('h1', {}, x.title), body], back);
}

/* ---------------- 学习记录 ---------------- */
function record() {
  const p = st.profile || {}, rows = [['name', '称呼'], ['job', '现在在做'], ['coding', '写代码'], ['goal', '想让智能体'], ['minutes', '每天'], ['style', '喜欢的讲法'], ['agent', '智能体的名字']];
  stage([h('h1', {}, over ? '今天的课上完了' : '学会了什么'), over ? h('p', { class: 'reply' }, online ? '进度都记好了，这一页可以关掉。下次打开这个网页，或者在自己电脑上开始上课，我们接着来。' : '进度都记好了，这一页可以关掉。下次回到你的代码助手，说一声「开始上课」，我们接着来。') : null, pointList(), h('h2', {}, '我记得的你'),
    h('dl', { class: 'facts' }, rows.map(([k, n]) => [h('dt', {}, n), ui.edit === k ? h('dd', {}, h('form', { class: 'field', onsubmit: async (e) => { e.preventDefault(); await post('profile', { ...p, [k]: e.target.v.value }); ui.edit = ''; await refresh(); drawStage(); } }, h('input', { name: 'v', value: p[k] || '', maxlength: 200, 'aria-label': n }), h('button', { class: 'btn2' }, '存下'))) : h('dd', {}, p[k] || '还没说'), ui.edit === k ? '' : h('button', { class: 'link', onclick: () => { ui.edit = k; drawStage(); } }, '改')])),
    (st.notes || []).length ? h('ul', { class: 'points' }, st.notes.map((n) => h('li', {}, h('span', {}, n.text), h('button', { class: 'link', onclick: async () => { await post('forget', { note: n.id }); await refresh(); drawStage(); } }, '忘掉'), n.why ? h('small', {}, '因为：' + n.why) : null))) : null,
    h('p', {}, ui.sure ? [h('span', {}, '背景、偏好和聊天都会删掉，找不回来。作业和分数不受影响。 '), h('button', { class: 'link', onclick: async () => { await post('forget', { all: true }); await refresh(); hush(); view = 'door'; door(); } }, '确定，全部忘掉'), h('button', { class: 'link', onclick: () => { ui.sure = false; drawStage(); } }, '算了')] : h('button', { class: 'link', onclick: () => { ui.sure = true; drawStage(); } }, '让阿布忘掉我')),
    h('p', { class: 'soft' }, st.model?.own ? '现在用的是你自己的模型。' : '现在用的是 OpenLabs 发给你的模型额度。', ' ', h('button', { class: 'link', onclick: () => { ui.mform = !ui.mform; drawStage(); } }, '换一个')),
    ui.mform ? h('form', { class: 'forms', onsubmit: async (e) => { e.preventDefault(); const f = e.target; try { await post('model', { baseUrl: f.u.value, token: f.t.value, model: f.m.value }); ui.mform = false; ui.note = '换好了。'; await refresh(); } catch (x) { ui.note = x.message; } drawStage(); } }, h('p', { class: 'soft' }, '填支持 Anthropic 格式的地址。' + (online ? 'key 只存在你自己的在线课堂里。' : 'key 只存在这台电脑上。') + ''), h('input', { class: 'line', name: 'u', placeholder: '模型地址（base_url）', 'aria-label': '模型地址' }), h('input', { class: 'line', name: 't', type: 'password', placeholder: 'key（token）', 'aria-label': 'key', autocomplete: 'off' }), h('input', { class: 'line', name: 'm', placeholder: '模型名', 'aria-label': '模型名' }), h('div', { class: 'acts' }, h('button', { class: 'btn2', type: 'submit' }, '存下'), st.model?.own ? h('button', { class: 'btn2', type: 'button', onclick: async () => { await post('model', { reset: true }); await refresh(); ui.mform = false; drawStage(); } }, '用回 OpenLabs 的') : null)) : null,
    h('p', { class: 'soft' }, '登录的账号：' + (st.email || '') + ' ', online ? null : h('button', { class: 'link', onclick: async () => { await post('logout'); await refresh(); view = 'door'; door(); } }, '换个账号')), st.contact?.wechat ? h('p', { class: 'soft' }, '微信号：' + st.contact.wechat + ' ', h('button', { class: 'link', onclick: async () => { await post('contact', {}); await refresh(); drawStage(); } }, '删掉')) : null, ui.note ? h('p', { class: 'reply' }, ui.note) : null],
  [st.plan ? h('button', { class: 'btn2', onclick: () => go('plan') }, '看我的计划') : null, h('span', { class: 'soft' }), over ? primary('看接下来学什么', async () => { over = false; await post('unit', { id: '' }).catch(() => {}); await refresh().catch(() => {}); go('plan'); }) : primary('回到课上', () => go(st.profile ? 'lesson' : 'intake'))]);
}

/* ---------------- 和课堂服务保持同步 ---------------- */
async function refresh() { const r = await call('state'); if (!r.ok) throw new Error('没连上课堂'); const s = await r.json(), same = st?.unit && s.unit?.id === st.unit.id && s.unit.beats?.length === st.unit.beats?.length; if (same) s.at = st.at; /* 走到第几步以这一页为准：路上的旧状态不能把人拉回上一步 */ st = s; drawTop(); }
addEventListener('beforeunload', (e) => { if (ui.wb?.dirty || ui.files?.dirty) { ui.wb?.save(); ui.files?.save(); e.preventDefault(); } });
addEventListener('message', (e) => { if (e.data?.ama === 'did' && ui.frame && e.source === ui.frame.contentWindow) post('event', { kind: 'play', i: st.at, text: String(e.data.what).slice(0, 40) + ':' + String(e.data.value).slice(0, 80) }).catch(() => {}); });
const busy = () => voice.speaking || listening || (ui.term && ui.over === false);
function live() {
  listen({
    busy,
    state(s) { if (st.v && s.v && s.v !== st.v) return void location.reload(); const at = st.at, unit = st.unit?.id, was = st.setup?.step; st = s; if (st.unit?.id === unit) st.at = at; if (view === 'door' || st.setup.step === 'signin' || st.setup.step === 'not_member') { if (view !== 'door') { hush(); view = 'door'; } if (was !== 'ready' || st.setup.step !== 'ready') door(); return; } drawTop(); if (view === 'lesson' && !ui.extra && !ui.drawing && ['task', 'write', 'submit', 'wrap', 'path'].includes(beat()?.type)) drawStage(); if (s.touched) { ui.wb?.changed(s.touched); ui.files?.changed(s.touched); if (view === 'lesson' && beat()?.type === 'code' && s.touched === beat().file) { ui.file = null; drawStage(); } } },
    live(m) { if (!ui.term) return; if (m.out) ui.term.append(m.out); if (ui.onLive) return ui.onLive(m); if (m.end) ui.term.append('\n（程序结束了，点「重新开始」再来一次）\n'); ui.term.scrollTop = ui.term.scrollHeight; },
    down(still) { gone ||= setTimeout(() => { if (still() && el.micNote) { el.micNote.textContent = online ? '和课堂断开了，正在重新连。写的东西都在。' : '和课堂断开了。回到你的代码助手，再说一声「开始上课」。'; el.micNote.hidden = false; } gone = null; }, 4000); },
    up() { clearTimeout(gone); gone = null; if (el.micNote?.textContent.startsWith('和课堂断开')) el.micNote.hidden = true; },
    rest(on, why) { resting = on ? why || '你有一会儿没动，课堂先歇着了，进度都存好了。点一下屏幕就接着上。' : ''; if (on && listening) toggleMic(); if (on && ui.term && ui.over === false) ui.onLive?.({ end: true }); drawBars(); if (!on) refresh().then(() => { if (view === 'lesson') drawBars(); else if (view === 'door') door(); }, () => {}); },
  });
}
let gone = null, started = false;
watchWake((w) => { if (st && view !== 'door') { if (w) { resting = '正在叫醒课堂，十几秒就好…'; drawBars(); } else if (resting.startsWith('正在叫醒')) { resting = ''; drawBars(); } return; } if (w && !started) { st = { setup: { step: 'wake', text: w.text } }; prep(); } });
function begin() {
  if (online) { st = { setup: { step: 'wake', text: '' } }; prep(); }
  refresh().then(() => { voice.muted = st.voice === false; door(); if (!started) live(); started = true; }, (e) => {
    if (online) { st = { setup: { step: e.member === false ? 'not_member' : 'wake', email: '', error: e instanceof TypeError ? LOST : e.message } }; if (e.member === false) $app.replaceChildren(h('div', { class: 'door' }, mountFace(), h('div', { class: 'mid' }, h('h1', { class: 'big' }, '这个账号还上不了课'), h('p', { class: 'reply', role: 'status' }, e.message)))); else prep(); return; }
    $app.replaceChildren(h('div', { class: 'door' }, h('div', { class: 'mid' }, h('h1', {}, '课堂没有打开'), h('p', {}, '回到你的代码助手，说一声「开始上课」，我就来了。'))));
  });
}
begin();
