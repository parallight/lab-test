'use strict';
/**
 * 按到来的时间排学习计划(Marvin 1229:不固定天数,最晚在直播课开始一周后学完)。
 * 纯函数:大纲 + 开课日期 + 今天 + 每天分钟数 + 学过哪些 → 哪天学哪节、排不排得下。
 */
const DAY = 86400000, LEVELS = ['core', 'more', 'deep'], USABLE = 0.8; // 只按八成时间排,留余量
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
const ms = (d) => Date.parse(d + 'T00:00:00Z');
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const localToday = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** 「1 小时」「30 分钟」「一个半小时」「2」→ 分钟 */
function minutesOf(text) {
  const CN = { 半: 0.5, 一: 1, 两: 2, 二: 2, 三: 3, 四: 4 };
  const s = String(text || '').replace(/\s+/g, '').replace(/[到至~\-–].*(?=小时|分)/, '');
  let m = /([\d.]+|[半一两二三四])个?(半)?(?:小时|钟头|h)(半)?/i.exec(s);
  if (m) return clamp(((CN[m[1]] ?? Number(m[1])) + (m[2] || m[3] ? 0.5 : 0)) * 60);
  m = /(\d+)分/.exec(s); if (m) return clamp(Number(m[1]));
  m = /^(\d+(?:\.\d+)?)$/.exec(s); if (m) return clamp(Number(m[1]) <= 8 ? Number(m[1]) * 60 : Number(m[1]));
  return 60;
}
const clamp = (n) => (Number.isFinite(n) ? Math.min(480, Math.max(10, Math.round(n))) : 60);

function makePlan({ units, start, today, minutes, done = [] }) {
  const learned = new Set(done), perDay = clamp(minutes);
  const list = units.map((u) => ({ id: u.id, title: u.title, minutes: u.minutes, level: LEVELS.includes(u.level) ? u.level : 'more', quick: !!u.quick, open: !!u.open, lesson: !!u.lesson, done: learned.has(u.id), date: '' }));
  const left = list.filter((u) => !u.done), sum = (a) => a.reduce((n, u) => n + u.minutes, 0);
  const end = isDate(start) ? iso(ms(start) + 7 * DAY) : '';
  const days = end ? Math.max(0, Math.round((ms(end) - ms(today)) / DAY) + 1) : 0;
  const room = end ? days * perDay * USABLE : Infinity;
  const core = left.filter((u) => u.level === 'core'), fits = sum(core) <= room;
  // 先放必学;排不下必学时先放「先学」的几节,再按顺序放别的必学。后一节要用到前一节做的东西,所以放不下就停,不跳着挑短的
  const take = new Set(); let used = 0;
  const add = (u) => { if (used + u.minutes > room) return false; take.add(u.id); used += u.minutes; return true; };
  if (fits) for (const lv of LEVELS) left.filter((u) => u.level === lv).forEach(add); else core.filter((u) => u.quick).every(add) && core.filter((u) => !u.quick).every(add);
  let spent = 0;
  for (const u of left) if (take.has(u.id)) { u.date = iso(ms(today) + Math.floor(spent / (perDay * USABLE)) * DAY); spent += u.minutes; }
  // 开课日期可能会改(Marvin 1229):具体日期不往外给,只给大概还有几天
  const startsIn = end ? Math.round((ms(start) - ms(today)) / DAY) : null;
  return { startsIn, days, minutes: perDay, fits, need: days ? Math.ceil(sum(core) / USABLE / days / 5) * 5 : 0, units: list };
}
/** 给阿布看的计划:他问来不来得及、先学什么,只照这个答 */
function planText(p) {
  if (!p) return ''; const on = p.units.filter((u) => u.date && !u.done), rest = p.units.filter((u) => !u.date && !u.done).length;
  return [p.startsIn === null ? '直播课时间还没定。' : `直播课${p.startsIn > 0 ? `大概还有 ${p.startsIn} 天开始` : '已经开始了'}，最晚开课后一周左右学完就来得及。开课时间可能会调整：他问具体哪天，只答一句：日期还可能调整，我只知道大概还有${p.startsIn > 0 ? ` ${p.startsIn} 天` : '几天'}。不要算出或猜一个日期，不说会通知他，也不说去问谁、去哪里看。`, `他每天学 ${p.minutes} 分钟。`,
    p.fits ? '必学的部分排得下。' : `必学的部分排不下：要全学完，每天得 ${p.need} 分钟。所以先学下面排上的这几节，别的开课后再补，不影响听直播课。`,
    `按顺序：${on.slice(0, 8).map((u) => `${u.date.slice(5)} ${u.title}${u.open ? '' : '（还没开放）'}`).join('；')}${on.length > 8 ? `；后面还有 ${on.length - 8} 节` : ''}。`, rest ? `另外 ${rest} 节以后再补。` : ''].join('');
}
module.exports = { makePlan, planText, minutesOf, localToday, isDate, LEVELS };
