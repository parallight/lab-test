'use strict';
/**
 * 找一个能用的 Python（3.10 以上）；没有就装一份只给课堂用的，放在 ~/.parallight/ama/python，不用管理员、不改系统。
 * 安装包是 python-build-standalone，先走 GitHub，不通走国内镜像；SHA-256 对不上就不解压。换版本时 sha 要一起换（官方 SHA256SUMS）。
 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const crypto = require('crypto');
const WIN = process.platform === 'win32';
const TAG = '20261215', VER = '3.12.16';
const BUILDS = {
  'darwin-arm64': ['aarch64-apple-darwin', '608715a9847420a9928bdf8d2fb8138b85fdd688880a5f957c25513160597255'],
  'darwin-x64': ['x86_64-apple-darwin', 'c6383b7e07bfda82bde259e716b1a66b57e794601bc883c4a60a14d5685fa995'],
  'win32-x64': ['x86_64-pc-windows-msvc', '51ce1061f62891598a63d3adefd55d4e6381ac82f2d2dbc7fe352511789831da'],
};
BUILDS['win32-arm64'] = BUILDS['win32-x64']; // Windows on ARM 能跑 x64 程序
const shown = (m) => Object.assign(new Error(m), { shown: true });
const run = (bin, args, timeout = 15000) => new Promise((ok) => cp.execFile(bin, args, { timeout, windowsHide: true }, (e, o, se) => ok({ ok: !e, out: String(o || ''), err: String(se || (e && e.message) || '') })));
const ownBin = (dir) => path.join(dir, VER, 'python', ...(WIN ? ['python.exe'] : ['bin', 'python3']));

async function candidates(dir) {
  const out = [[ownBin(dir), []]], E = process.env;
  if (WIN) { out.push(['py', ['-3']], ['python', []], ['python3', []]); if (E.LOCALAPPDATA) for (const v of ['313', '312', '311', '314']) out.push([path.join(E.LOCALAPPDATA, 'Programs', 'Python', 'Python' + v, 'python.exe'), []]); return out; }
  const dirs = [...String(E.PATH || '').split(':'), '/opt/homebrew/bin', '/usr/local/bin', '/Library/Frameworks/Python.framework/Versions/Current/bin', '/usr/bin'];
  // Mac 没装命令行工具时，/usr/bin/python3 只会弹出安装窗口：先问 xcode-select，别去碰它
  const stub = process.platform === 'darwin' && !(await run('/usr/bin/xcode-select', ['-p'])).ok;
  for (const d of new Set(dirs)) if (d && path.isAbsolute(d) && !(stub && path.resolve(d) === '/usr/bin')) for (const n of ['python3', 'python3.13', 'python3.12', 'python3.11']) out.push([path.join(d, n), []]);
  return out;
}
async function findPython(dir) {
  const seen = new Set();
  for (const [bin, pre] of await candidates(dir)) {
    const key = bin + pre; if (seen.has(key) || (path.isAbsolute(bin) && !fs.existsSync(bin))) continue; seen.add(key);
    const r = await run(bin, [...pre, '-c', 'import sys;print(sys.version_info[0]*100+sys.version_info[1]);print(sys.executable)']), [v, exe] = r.out.trim().split(/\r?\n/);
    if (r.ok && Number(v) >= 310 && exe && !/WindowsApps/i.test(exe)) return exe; // WindowsApps 里的是应用商店的占位
  }
  return '';
}
async function download(name, want, dest, { log, progress }) {
  const n = name.replace('+', '%2B'), urls = [`https://github.com/astral-sh/python-build-standalone/releases/download/${TAG}/${n}`, `https://registry.npmmirror.com/-/binary/python-build-standalone/${TAG}/${n}`];
  for (const u of urls) {
    try {
      const stop = new AbortController(); let clock = setTimeout(() => stop.abort(), 20000); // 20 秒没有新数据就换下一个地址
      const r = await fetch(u, { signal: stop.signal }); if (!r.ok) throw new Error('HTTP ' + r.status);
      const total = Number(r.headers.get('content-length')) || 0, parts = []; let got = 0, last = 0;
      for await (const c of r.body) { clearTimeout(clock); clock = setTimeout(() => stop.abort(), 20000); parts.push(c); got += c.length; const p = total ? Math.floor((got / total) * 100) : 0; if (p >= last + 5) { last = p; progress(`正在下载 Python，${p}%`); } }
      clearTimeout(clock); const buf = Buffer.concat(parts); if (crypto.createHash('sha256').update(buf).digest('hex') !== want) throw new Error('sha256 mismatch');
      fs.writeFileSync(dest, buf); return;
    } catch (e) { log(`python download ${new URL(u).host}: ${e.message || e}`); }
  }
  throw shown('Python 没下载成功，检查一下网络再试。');
}
async function ensurePython({ dir, log, progress }) {
  const have = await findPython(dir); if (have) return have;
  const b = BUILDS[`${process.platform}-${process.arch}`]; if (!b) throw shown('这台电脑上没找到 Python。从 python.org 装 Python 3.12，再回来点「再试一次」。');
  progress('正在下载 Python'); const to = path.join(dir, VER), tmp = to + '.part'; fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
  const gz = path.join(tmp, 'python.tar.gz'); await download(`cpython-${VER}+${TAG}-${b[0]}-install_only_stripped.tar.gz`, b[1], gz, { log, progress });
  progress('正在安装 Python'); const tar = WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar', r = await run(tar, ['-xzf', gz, '-C', tmp], 300000);
  if (!r.ok) { log('python untar: ' + r.err.slice(0, 200)); throw shown('Python 没装好，再试一次。'); }
  fs.rmSync(gz, { force: true }); fs.rmSync(to, { recursive: true, force: true }); fs.renameSync(tmp, to);
  const py = await findPython(dir); if (!py) throw shown('Python 装好了，但还跑不起来。重启一次电脑再试。'); return py;
}
module.exports = { ensurePython, findPython, BUILDS };
