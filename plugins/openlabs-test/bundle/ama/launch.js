'use strict';
/**
 * 找到或启动学员电脑上的课堂，要一张入场券。openlabs 插件（MCP 工具）和 VS Code 插件都用这一份，开的是同一个课堂。
 * 已经开着的直接用，不管是哪一版：课堂会自己更新（update.js）。
 * class.json（0600）里的 key 只在这里用，不进工具结果、不进日志；入场券 10 分钟内、一次有效。
 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const amaDir = (home, site) => path.join(home, '.parallight', 'ama', new URL(site).host.replace(/[^a-z0-9.-]/gi, '_'));
function readClass(home, site) { try { const c = JSON.parse(fs.readFileSync(path.join(amaDir(home, site), 'class.json'), 'utf8')); return Number.isInteger(c.port) && c.port > 0 && c.port < 65536 && typeof c.key === 'string' ? c : null; } catch (_) { return null; } }
async function call(c, p, method = 'GET', body) {
  try { const r = await fetch(`http://127.0.0.1:${c.port}${p}`, { method, headers: { 'x-ama-key': c.key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(4000) }); return r.ok ? await r.json() : null; } catch (_) { return null; }
}
async function running({ home, site }) { const c = readClass(home, site), info = c && (await call(c, '/plugin/info')); return info ? { c, info } : null; }
const usedBefore = ({ home, site }) => fs.existsSync(path.join(amaDir(home, site), 'account.json'));
const start = ({ node, runner, env, home }) => { const c = cp.spawn(node, [runner], { cwd: home, env, detached: true, stdio: 'ignore', windowsHide: true }); c.on('error', () => {}); c.unref(); };

/**
 * site：https://openlabs.live 或 https://test.openlabs.live；runner：run.js 的完整路径；node：用哪个 Node 启动；
 * account（可选）：{ site, token, email, expiresAt }，课堂里还没人登录时才用。打不开返回 null。
 */
async function openClass({ site, home, node = process.execPath, runner, env = process.env, unit, account, launch = start, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let r = await running({ home, site });
  if (!r) {
    if (!runner || !fs.existsSync(runner)) return null;
    launch({ node, runner, home, env: { ...env, PARALLIGHT_TEACHBOARD_BASE: site } });
    for (let i = 0; i < 75 && !r; i++) { await wait(200); r = await running({ home, site }); }
    if (!r) return null;
  }
  if (account) await call(r.c, '/plugin/account', 'POST', account);
  const t = await call(r.c, '/plugin/ticket' + (unit ? '?unit=' + encodeURIComponent(unit) : ''), 'POST');
  return t && /^http:\/\/127\.0\.0\.1:\d+\/\?t=[\w-]+$/.test(t.url) ? { url: t.url, info: r.info } : null;
}
module.exports = { openClass, running, usedBefore, amaDir };
