'use strict';
/**
 * 课堂服务本身：独立的小程序，关掉终端 / 代码助手也不会断课。由 run.js 启动。
 * 地址和钥匙写在 ~/.parallight/ama/<站点>/class.json（0600）；两小时没人用就自己退出。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const { makeHost, writePrivate } = require('./host');
const { makeClassroom } = require('./server');
const { fetchUpdate, use } = require('./update');

/** 在线课堂：跑在学员自己的沙箱里，由网站叫醒（parallight-lab/src/lib/alms/ama-online.ts），端口和钥匙从环境变量来 */
const onlineOf = (e) => (/^[\w-]{32,64}$/.test(e.AMA_ONLINE_KEY || '') && Number(e.AMA_ONLINE_PORT) > 1024 ? { key: e.AMA_ONLINE_KEY, port: Number(e.AMA_ONLINE_PORT) } : null);
async function start({ site, dir, appDir, version, root, bundled, launcher }) {
  const home = os.homedir(), file = path.join(dir, 'class.json');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const logFile = path.join(dir, 'log.txt'); try { if (fs.statSync(logFile).size > 500000) fs.truncateSync(logFile); } catch (_) {}
  const log = (m) => { try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${String(m).replace(/(alms1|almsc1|plk_|Bearer |Basic )[\w.+/=-]+/g, '$1***').replace(/\/\/[^@\s/]+@/g, '//***@').slice(0, 500)}\n`, { mode: 0o600 }); } catch (_) {} };
  const online = onlineOf(process.env), host = makeHost({ site, home, log, online: !!online }), room = makeClassroom(host, { version, online, quit: () => stop(), update: () => look() });
  let again = null; if (process.env.AMA_AGAIN === '1') { try { again = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {} }
  const { port, key } = await room.listen(again); writePrivate(file, JSON.stringify({ port, key, pid: process.pid, version }));
  function stop(keep) { if (!keep) try { const c = JSON.parse(fs.readFileSync(file, 'utf8')); if (c.pid === process.pid) fs.rmSync(file, { force: true }); } catch (_) {} setTimeout(() => process.exit(0), 200); room.close(); }
  process.on('uncaughtException', (e) => log('uncaught ' + (e.stack || e))); process.on('unhandledRejection', (e) => log('unhandled ' + ((e && e.stack) || e)));
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { if (s !== 'SIGHUP') stop(); });
  log(`start ${version}`); host.prepare();
  /* 更新：开着就每小时看一次；下载好了等空下来再换（不在一节课的中间），网页自己接上 */
  let ready = '', looking = false;
  const look = async () => { if (looking || ready || process.env.AMA_NO_UPDATE === '1') return; looking = true; try { ready = await fetchUpdate({ site, appDir, running: version, root, log }); } catch (e) { log('update: ' + e.message); } looking = false; swap(); };
  const swap = () => { if (!ready || !room.idle()) return; use(appDir, ready, version, bundled); ready = ''; log('update: restarting'); room.close(); cp.spawn(process.execPath, [launcher], { cwd: home, env: { ...process.env, AMA_AGAIN: '1' }, detached: true, stdio: 'ignore', windowsHide: true }).unref(); stop(true); };
  setTimeout(look, 5000); setInterval(look, 3600000); setInterval(swap, 5000);
  setInterval(() => { if (Date.now() - room.lastUsed() > 2 * 3600000) stop(); }, 60000);
}
module.exports = { start };
