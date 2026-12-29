'use strict';
/**
 * 启动课堂。插件带着这一份；它挑出该用的版本（下载好的更新，或者插件自带的）再启动。
 * 新版没起来，记下来、换回能用的那一版。
 */
const path = require('path');
const os = require('os');
const { siteOf } = require('./host');
const { pick, mark, manifestOf } = require('./update');

const site = siteOf(process.env.PARALLIGHT_TEACHBOARD_BASE, process.env.AMA_DEV === '1'), dir = path.join(os.homedir(), '.parallight', 'ama', new URL(site).host.replace(/[^a-z0-9.-]/gi, '_')), appDir = path.join(dir, 'app');
const bundled = { version: manifestOf(__dirname).version, root: __dirname };
(async () => {
  for (let i = 0; i < 3; i++) {
    const p = pick(appDir, bundled); mark(appDir, { trying: p.root === bundled.root ? '' : p.version, bad: p.bad });
    try { await require(path.join(p.root, 'main.js')).start({ site, dir, appDir, version: p.version, root: p.root, bundled: bundled.version, launcher: __filename }); mark(appDir, { trying: '' }); return; } catch (e) { if (p.root === bundled.root) { try { require('fs').appendFileSync(path.join(dir, 'log.txt'), 'start: ' + (e.message || e) + '\n'); } catch (_) {} process.exit(1); } }
  }
})();
