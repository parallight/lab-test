'use strict';
/**
 * 两份学习记录合成一份（这台电脑和网页各上过一段，或者两边同时开着）。
 * 原则：谁的都不丢。知识点只往上走；聊天、了解、事件两边都留；学员让忘掉的，合并也不会带回来。
 * 输入都已经过 cleanMemory()。
 */
const RANK = { said: 1, review: 2, done: 3 };
const later = (a, b) => (a >= b ? a : b), earlier = (a, b) => (!a ? b : !b ? a : a < b ? a : b);
function mergePoint(a, b, due) {
  if (!a || !b) return a || b; const [o, n] = a.at <= b.at ? [a, b] : [b, a];
  if (o.s === 'review' && n.s === 'said' && o.at < n.at && !due) return n; // 复习那一问后来答对了，和课堂里一样算聊到过
  return n.s === 'review' || RANK[n.s] >= RANK[o.s] ? n : o; // 「要复习」是后来判断的，可以盖过「会了」；「聊到过」不行
}
/** 一步一步引导过的那几段：同一段以后来的那次为准，这样在手机上复习过的，回到电脑不会再问一遍 */
function mergeHelp(a = {}, b = {}) { const out = { ...a }; for (const [k, x] of Object.entries(b)) if (!out[k] || out[k].at < x.at) out[k] = x; return out; }
function mergeUnit(a, b) {
  if (!a || !b) return a || b;
  const [o, n] = a.movedAt === b.movedAt ? (a.at <= b.at ? [a, b] : [b, a]) : a.movedAt < b.movedAt ? [a, b] : [b, a]; // 走到哪一步以最后动过的那边为准
  const help = mergeHelp(o.help, n.help), due = (k) => Object.values(help).some((x) => x.due && x.point === k);
  const points = {}; for (const k of new Set([...Object.keys(o.points), ...Object.keys(n.points)])) points[k] = mergePoint(o.points[k], n.points[k], due(k));
  const path = n.path || o.path;
  return { ...n, ...(path ? { path } : {}), points, help, done: a.done || b.done, twice: n.twice || o.twice, startedAt: earlier(a.startedAt, b.startedAt), doneAt: earlier(a.doneAt, b.doneAt) };
}
function union(a, b, key, cut, keep) {
  const seen = new Map(); for (const x of [...a, ...b]) if (x.at > cut || (!x.at && !cut)) seen.set(key(x), seen.get(key(x)) || x);
  return [...seen.values()].sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0)).slice(-keep);
}
function mergeMemory(a, b, { chat = 40, events = 300, notes = 30 } = {}) {
  const [o, n] = a.updatedAt <= b.updatedAt ? [a, b] : [b, a], clearedAt = later(a.clearedAt, b.clearedAt), gone = [...new Set([...o.gone, ...n.gone])].slice(-100);
  const who = [n, o].filter((m) => m.profile && !(clearedAt && m.profileAt <= clearedAt)).sort((x, y) => (x.profileAt < y.profileAt ? 1 : x.profileAt > y.profileAt ? -1 : 0))[0];
  const units = {}; for (const k of new Set([...Object.keys(o.units), ...Object.keys(n.units)])) units[k] = mergeUnit(o.units[k], n.units[k]);
  const texts = new Set(), all = union(o.notes, n.notes, (x) => x.id, clearedAt, 60).filter((x) => !gone.includes(x.id) && !texts.has(x.text) && texts.add(x.text)).slice(-notes);
  return {
    ...n, clearedAt, gone, units, notes: all, profile: who ? who.profile : null, profileAt: who ? who.profileAt : '',
    chat: union(o.chat, n.chat, (x) => `${x.at}|${x.me}|${x.text}`, clearedAt, chat), events: union(o.events, n.events, (x) => `${x.at}|${x.kind}|${x.i}|${x.text}`, clearedAt, events),
    updatedAt: n.updatedAt,
  };
}
/** 内容一样不一样（不看存的时间和是谁存的） */
const sameMemory = (a, b) => { const s = ({ updatedAt, seat, ...m }) => JSON.stringify(sorted(m)); return s(a) === s(b); };
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
module.exports = { mergeMemory, sameMemory };
