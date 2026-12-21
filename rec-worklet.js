/* Orecchio meccanico: prelievo dei campioni grezzi dal microfono, fuori dal filo principale.
   Raccoglie blocchi da 4096 campioni e li passa alla pagina; a "stop" svuota il resto e avvisa. */
class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(4096); this.n = 0; this.on = true;
    this.port.onmessage = (e) => { if (e.data === "stop") { this.flush(); this.on = false; this.port.postMessage("done"); } };
  }
  flush() { if (this.n) { const out = this.buf.slice(0, this.n); this.port.postMessage(out, [out.buffer]); this.n = 0; } }
  process(inputs) {
    if (!this.on) return false;
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      let off = 0;
      while (off < ch.length) {
        const k = Math.min(ch.length - off, this.buf.length - this.n);
        this.buf.set(ch.subarray(off, off + k), this.n); this.n += k; off += k;
        if (this.n === this.buf.length) this.flush();
      }
    }
    return true;
  }
}
registerProcessor("pcm-tap", PcmTap);
