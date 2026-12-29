// 阿码的声音和耳朵。声音:一句句向本机服务要 mp3,按顺序放,顺便算口型。耳朵:打开麦克风后自己判断一段话说完了没有。
// 从线上数字人面试(parallight-lab/src/app/interview/speech.ts)移过来的,判断门槛一致。

export class Voice {
  constructor() { this.q = []; this.gen = 0; this.busy = false; this.muted = false; this.ctx = null; this.spoken = ''; }
  async unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext(); this.gain = this.ctx.createGain(); this.an = this.ctx.createAnalyser(); this.an.fftSize = 1024; this.an.smoothingTimeConstant = 0.5;
      this.gain.connect(this.an); this.an.connect(this.ctx.destination); this.T = new Float32Array(1024); this.F = new Uint8Array(512);
    }
    await this.ctx.resume();
  }
  get speaking() { return this.busy || this.q.length > 0; }
  /** 排一句。onstart 在开始念(或者静音时立刻)调用 */
  say(text, onstart) {
    const item = { text, onstart, audio: null };
    this.q.push(item);
    if (!this.muted && this.ctx) this.fetchAhead();
    this.pump();
  }
  /** 最多提前取两句:语音服务全站的并发有限 */
  fetchAhead() { for (const x of this.q.slice(0, 2)) if (!x.audio) x.audio = this.load(x.text); }
  async load(text) {
    try {
      const r = await fetch('/api/say', { method: 'POST', headers: { 'content-type': 'application/json', 'x-ama': '1' }, body: JSON.stringify({ text }) });
      if (!r.ok) return null;
      return await this.ctx.decodeAudioData(await r.arrayBuffer());
    } catch { return null; }
  }
  async pump() {
    if (this.busy) return;
    const x = this.q[0];
    if (!x) { this.onidle?.(); return; }
    this.busy = true;
    const gen = this.gen;
    if (this.muted || !this.ctx) { x.onstart?.(); this.q.shift(); this.busy = false; queueMicrotask(() => gen === this.gen && this.pump()); return; }
    this.fetchAhead();
    const buf = await x.audio;
    if (gen !== this.gen) return;
    x.onstart?.(); this.spoken = x.text;
    const next = () => { if (gen !== this.gen) return; this.q.shift(); this.busy = false; this.src = null; this.pump(); };
    if (!buf) { this.timer = setTimeout(next, Math.min(1200, x.text.length * 60)); return; } // 没取到声音:字幕已经在了,不耽误
    const src = this.ctx.createBufferSource(); src.buffer = buf; src.connect(this.gain); src.onended = next; this.src = src; src.start();
  }
  stop() { this.gen++; clearTimeout(this.timer); if (this.src) { this.src.onended = null; try { this.src.stop(); } catch {} this.src = null; } this.q = []; this.busy = false; this.duck(false); }
  mute(on) { this.muted = on; if (on) this.stop(); }
  duck(on) { if (this.ctx) this.gain.gain.setTargetAtTime(on ? 0.2 : 1, this.ctx.currentTime, 0.04); }
  lips() {
    if (!this.ctx || !this.src) return { open: 0, wide: 0, round: 0 };
    this.an.getFloatTimeDomainData(this.T); this.an.getByteFrequencyData(this.F);
    let e = 0; for (const x of this.T) e += x * x;
    const rms = Math.sqrt(e / this.T.length), hz = this.ctx.sampleRate / 1024;
    const band = (a, b) => { let s = 0, n = 0; for (let i = Math.round(a / hz); i < b / hz; i++) { s += this.F[i]; n++; } return s / n / 255; };
    const lo = band(200, 700), mid = band(700, 1500), hi = band(1900, 3600), sum = lo + mid + hi + 0.01, v = Math.min(1, rms * 7.5), on = rms > 0.008 ? 1 : 0;
    const c = (x) => on * Math.max(0, Math.min(1, x));
    return { open: c(v * (0.55 + (mid / sum) * 1.4)), wide: c((hi / sum) * 4.2 - 0.5), round: c((lo / sum) * 3 - 1.15) };
  }
}

const CHUNK_MS = 50, PAUSE = 16;
export class Ears {
  constructor(ev) { this.ev = ev; this.pre = []; this.buf = []; this.loud = 0; this.still = 0; this.voiced = 0; this.floor = 0.006; this.on = false; this.stream = null; }
  static ok() { return !!navigator.mediaDevices?.getUserMedia && typeof AudioWorkletNode !== 'undefined'; }
  async open() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.ctx = new AudioContext({ sampleRate: 16000 });
    await this.ctx.audioWorklet.addModule('/mic-worklet.js');
    const n = new AudioWorkletNode(this.ctx, 'mic', { numberOfOutputs: 0 });
    this.ctx.createMediaStreamSource(this.stream).connect(n);
    n.port.onmessage = (e) => this.chunk(e.data);
  }
  chunk(pcm) {
    if (!this.stream) return;
    let e = 0; for (const x of pcm) e += x * x;
    const r = Math.sqrt(e / pcm.length) / 32768;
    if (!this.on && r < this.floor * 3) this.floor = Math.max(0.002, this.floor * 0.95 + r * 0.05);
    const hit = r > Math.max(this.ev.speaking() ? 0.02 : 0.011, this.floor * (this.on ? 2.2 : 3.2));
    if (!this.on) {
      this.pre.push(pcm); if (this.pre.length > 9) this.pre.shift();
      this.loud = hit ? this.loud + 1 : Math.max(0, this.loud - 1);
      if (this.loud < 3) return;
      this.on = true; this.still = 0; this.voiced = 3; this.buf = this.pre.splice(0); this.ev.start(); return;
    }
    this.buf.push(pcm);
    if (hit) { this.still = 0; if (++this.voiced === 600 / CHUNK_MS) this.ev.sure(); } else this.still++;
    if (this.still >= PAUSE || this.buf.length > 30000 / CHUNK_MS) this.flush();
  }
  flush() { if (!this.on) return; this.on = false; this.loud = 0; this.ev.phrase(toWav(this.buf.splice(0))); }
  close() { this.stream?.getTracks().forEach((t) => t.stop()); this.stream = null; this.ctx?.close(); this.ctx = null; this.on = false; this.buf = []; this.pre = []; }
}

export function toWav(chunks, rate = 16000) {
  const n = chunks.reduce((a, c) => a + c.length, 0), v = new DataView(new ArrayBuffer(44 + n * 2));
  const tag = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  tag(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); tag(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); tag(36, 'data'); v.setUint32(40, n * 2, true);
  let o = 44; for (const c of chunks) for (const x of c) { v.setInt16(o, x, true); o += 2; }
  return new Blob([v.buffer], { type: 'audio/wav' });
}

const norm = (s) => s.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
const BACK = /^(嗯+|啊+|哦+|呃+|对+|好+|好的|是的?|哈+|呵+|mm+|uh+|um+|yeah|ok|okay)$/;
/** 阿码说话时收到的这段,是不是它自己的回声,或者只是「嗯」「对」 */
export function notAnInterruption(text, spoken) {
  const t = norm(text), s = norm(spoken);
  if (!t || BACK.test(t) || s.includes(t)) return true;
  let hit = 0; for (const c of t) if (s.includes(c)) hit++;
  return t.length > 3 && /\p{Script=Han}/u.test(t) && hit / t.length > 0.8;
}
