registerProcessor('mic', class extends AudioWorkletProcessor {
  b = new Int16Array(800); n = 0
  process([[x]]) { if (x) for (const v of x) { this.b[this.n++] = Math.max(-1, Math.min(1, v)) * 32767; if (this.n === 800) { this.port.postMessage(this.b.slice()); this.n = 0 } } return true }
})
