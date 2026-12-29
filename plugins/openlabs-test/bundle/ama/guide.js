'use strict';
/**
 * 学员答不上来时的引导：一次一个小问题，答错就换一个更小的，几次还不行才讲清楚，再换个角度问一次。
 * 问题、选项、每个选项的回应、配图和讲解都提前写好，放在课程仓库的 ama/help/<单元>.json;模型只负责听懂学员说的是哪一个意思。
 *
 * 教学方法改写自 Jane Street 的 socratic-tutor(https://github.com/janestreet/agent_skills),许可证见 license-socratic-tutor.txt。
 * 和原版不同：不做开场测验和技能图；语气更软；每一段都有出口，不会一直问下去。
 *
 * 一段引导：
 *   { id, point, title, asks:[能接上的那几个问题], pic:{kind,items}, steps:[{when,ask,options,easy:{ask,options}}], tell:[讲清楚的几句], again:{ask,options}, review:{ask,options} }
 *   options:[{t,say,ok?}],正好一个 ok。pic.items[].show = 想通了几步以后才露出来。
 */
const TELL = /直接(?:告诉|说给|讲给|给)我|(?:你|能|可以|请|快|就)[^，。,.]{0,4}直接(?:告诉|说|讲)(?!没|不|「|它|他|她)|直接(?:说|讲|给|公布|看)(?:一下)?(?:出)?(?:答案|吧)|告诉我(?:答案|吧|就行|得了)|(?:给|让)我(?:看|说|讲)?(?:一下|下)?答案|^(?:快|请)?(?:说|讲|给|看|公布)(?:一下|下)?答案|答案(?:到底)?是(?:什么|啥)|别(?:再)?(?:问我|问了|卖关子)|不想(?:猜|想|答|回答)了?(?:[，。！,.!]|$)/;
const DUNNO = /^(?:[嗯呃啊哦额唔那个，,。.…\s]|我|真的|完全|还是|也|有点|就是|这个|这题|这道题)*(?:不知道|不会|不懂|不明白|不清楚|不太懂|不太明白|不太会|没听懂|没看懂|没懂|没明白|没学会|搞不懂|弄不懂|听不懂|看不懂|想不出来|答不上来|答不出来|说不上来|说不清楚|忘了|没概念|没头绪)(?:[了啊呀呢吧诶哎欸，,。.！!…\s]|怎么说|怎么答|该怎么说|这个|这题|是什么意思|什么意思|啥意思)*$/;
/** 开头那一句。写死，不让模型说：试过让它自己接话，三次里有两次把答案说出来了 */
const OPEN = { dunno: '没关系，我们一步一步想。', wrong: '谢谢你说出来。这里还差一点，我们一步一步想。', chat: '我们一步一步想。', check: '这里试了好几次了，先停一下，我们把道理想清楚。', review: '先回头看一眼前面学过的，就一个小问题。' };
const flat = (t) => String(t).toLowerCase().replace(/[\s，。、；：！？,.;:!?「」“”"'（）()]/g, '');

const goodQ = (q) => !!q && typeof q.ask === 'string' && Array.isArray(q.options) && q.options.length > 1 && q.options.every((o) => o && typeof o.t === 'string' && typeof o.say === 'string') && q.options.filter((o) => o.ok).length === 1;
const goodLadder = (x) => !!x && /^[a-z][a-z0-9-]{1,40}$/.test(x.id || '') && typeof x.title === 'string' && Array.isArray(x.steps) && x.steps.length > 0 && x.steps.every((s) => goodQ(s) && goodQ(s.easy)) && Array.isArray(x.tell) && x.tell.length > 0 && goodQ(x.again) && goodQ(x.review);

/** 学员打的字、说的话 → 第几个选项。对不上返回 -1,交给模型听 */
function pickOf(text, options) {
  const t = flat(text); if (!t) return -1;
  const same = options.findIndex((o) => flat(o.t) === t); if (same >= 0) return same;
  const m = /^(?:我)?(?:选|觉得是|猜)?第?([一二三四1234abcd])(?:个|项)?$/.exec(t); if (m) { const i = '一二三四1234abcd'.indexOf(m[1]) % 4; return i < options.length ? i : -1; }
  return -1;
}
/** 换一下顺序，不让对的总在同一个位置。同一个问题每次顺序一样 */
const order = (q) => { const n = q.options.length, k = [...q.ask].reduce((a, c) => a + c.charCodeAt(0), 0) % n; return q.options.map((_, i) => q.options[(i + k) % n]); };

/** x = 一段引导；own = 从哪个问题过来的(最后要用自己的话再答一次)；from = 从第几步开始 */
function start(x, { own = null, i = 0, from = 0, review = false } = {}) {
  return { x, i, own, missed: [], lost: 0, k: Math.max(0, Math.min(x.steps.length - 1, from)), easy: false, wrong: 0, told: false, review, stage: review ? 'review' : 'step', tried: [], end: null };
}
const question = (g) => (g.stage === 'step' ? (g.easy ? g.x.steps[g.k].easy : g.x.steps[g.k]) : g.stage === 'again' ? g.x.again : g.stage === 'review' ? g.x.review : null);
const optionsOf = (g) => { const q = question(g); return q ? order(q) : []; };

const finish = (g, how, lines) => { g.stage = 'end'; g.end = { how }; g.tried = []; return lines; };
/** 讲清楚。asked = 学员自己要的：讲完就让他走，不再追着问 */
function tell(g, asked) {
  g.told = true; g.tried = []; if (g.stage === 'review') return finish(g, 'told', [...g.x.tell, '没关系。这一点记在学习记录里了，想看随时能看。']);
  if (asked) return finish(g, 'told', [...g.x.tell, '先记到这儿，过一会儿我再问你一次。']);
  g.stage = 'again'; return [...g.x.tell, '换个例子，你再试一次。', g.x.again.ask];
}
/** 选了一个。返回阿码要说的话 */
function pick(g, n) {
  const q = question(g), o = optionsOf(g)[n]; if (!q || !o) return null;
  if (o.ok) {
    g.tried = [];
    if (g.stage === 'again') return finish(g, g.told ? 'told' : 'self', [o.say, ...(g.told ? ['这次对了。过一会儿我再问你一次，看它是不是真的留下来了。'] : [])]);
    if (g.stage === 'review') return finish(g, 'kept', [o.say]);
    g.k++; g.easy = false;
    if (g.k < g.x.steps.length) return [o.say, question(g).ask];
    if (g.own) { g.stage = 'own'; return [o.say, '现在回到刚才的问题，用你自己的话说说看。', g.own.ask]; }
    g.stage = 'again'; return [o.say, '再试一个。', g.x.again.ask];
  }
  g.wrong++; g.tried.push(o.t); g.missed.push(o.t);
  if (g.stage === 'again') return finish(g, 'told', [o.say, `是「${g.x.again.options.find((y) => y.ok).t}」。先放着，过一会儿我们再看一次。`]);
  return miss(g, [o.say]);
}
/** 没答对：换更小的问题；小问题也没答对，或者一共错了三次，就讲清楚 */
function miss(g, lines) {
  if (g.stage === 'step' && !g.easy && g.wrong < 3) { g.easy = true; g.tried = []; return [...lines, '我换个小一点的问题。', question(g).ask]; }
  return [...lines, ...tell(g)];
}
const dunno = (g) => { g.wrong++; return g.stage === 'again' ? finish(g, 'told', [`是「${g.x.again.options.find((y) => y.ok).t}」。先放着，过一会儿我们再看一次。`]) : miss(g, ['没关系，不会很正常。']); };
/** 用自己的话答的那一次 */
function own(g, ok, lines) {
  if (ok) return finish(g, 'self', [...lines]);
  g.wrong++; return ['还差一点，我来说一遍。', ...tell(g)];
}
/** 说的话对不上任何一个选项：先请他点一个，再对不上就当没答对 */
const lost = (g) => (g.lost++ ? dunno(g) : ['我没对上号。看看右边哪一个最像你想的，点一下就行。']);
/** 给网页看的：不带对错 */
function view(g) {
  const q = question(g), n = g.stage === 'end' || g.told ? 99 : g.stage === 'own' || g.stage === 'again' ? g.x.steps.length : g.stage === 'review' ? 0 : g.k;
  const pic = g.x.pic && g.stage !== 'review' ? { kind: g.x.pic.kind, items: g.x.pic.items.map(({ show, ...it }) => (show && show > n ? { hidden: true } : it)) } : null;
  return { title: g.x.title, stage: g.stage, ask: q ? q.ask : g.stage === 'own' ? g.own.ask : '', options: optionsOf(g).map((o) => o.t), tried: [...g.tried], easy: g.easy, pic, tell: g.told ? g.x.tell : [], end: g.end && g.end.how, review: g.review };
}
module.exports = { OPEN, TELL, DUNNO, goodLadder, goodQ, pickOf, start, question, optionsOf, pick, dunno, tell, own, lost, finish, view };
