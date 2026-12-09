// Procedural sound effects with the Web Audio API (no audio files needed).
export class Sfx {
  constructor() { this.ctx = null; this.rumble = null; }

  ensure() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.7;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }

  tone(freq, start, dur, { type = 'sine', gain = 0.2, attack = 0.01, freqEnd = null } = {}) {
    const ctx = this.ctx, t = ctx.currentTime + start;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + dur + 0.05);
  }

  noiseBurst(start, dur, { type = 'bandpass', freq = 1000, freqEnd = null, q = 1, gain = 0.3 } = {}) {
    const ctx = this.ctx, t = ctx.currentTime + start;
    const src = ctx.createBufferSource(); src.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random()); src.stop(t + dur + 0.05);
  }

  click() { this.ensure(); this.tone(880, 0, 0.12, { type: 'triangle', gain: 0.25 }); this.tone(1320, 0.05, 0.15, { gain: 0.15 }); }

  whoosh(dur = 1.4) { this.ensure(); this.noiseBurst(0, dur, { freq: 300, freqEnd: 2400, q: 2, gain: 0.35 }); }

  rumbleStart() {
    this.ensure();
    const ctx = this.ctx;
    const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
    const g = ctx.createGain(); g.gain.value = 0.0001;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 9;
    const lfoGain = ctx.createGain(); lfoGain.gain.value = 0.09;
    lfo.connect(lfoGain).connect(g.gain);
    src.connect(f).connect(g).connect(this.master);
    g.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + 0.4);
    src.start(); lfo.start();
    // drum roll underneath
    const roll = setInterval(() => this.tone(110 + Math.random() * 20, 0, 0.08, { type: 'triangle', gain: 0.12 }), 70);
    this.rumble = { src, g, lfo, roll };
  }

  rumbleStop() {
    if (!this.rumble) return;
    const { src, g, lfo, roll } = this.rumble, t = this.ctx.currentTime;
    clearInterval(roll);
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    src.stop(t + 0.6); lfo.stop(t + 0.6);
    this.rumble = null;
  }

  levitate(dur = 3) {
    this.ensure();
    this.tone(220, 0, dur, { type: 'sine', gain: 0.12, attack: 0.6, freqEnd: 660 });
    this.tone(330, 0, dur, { type: 'triangle', gain: 0.05, attack: 0.8, freqEnd: 990 });
    const notes = [1047, 1175, 1319, 1568, 1760, 2093];
    for (let i = 0; i < 18; i++) this.tone(notes[i % notes.length] * (i > 11 ? 2 : 1), 0.2 + i * (dur / 20), 0.5, { gain: 0.04 });
  }

  unfold() {
    this.ensure();
    for (let i = 0; i < 4; i++) this.noiseBurst(i * 0.09, 0.12, { type: 'highpass', freq: 2500 + Math.random() * 2000, gain: 0.25 });
  }

  fanfare() {
    this.ensure();
    const seq = [523, 659, 784, 1047];
    seq.forEach((f, i) => { this.tone(f, i * 0.12, 0.35, { type: 'triangle', gain: 0.2 }); this.tone(f * 2, i * 0.12, 0.3, { gain: 0.05 }); });
    [523, 659, 784, 1047, 1319].forEach(f => { this.tone(f, 0.55, 1.8, { type: 'triangle', gain: 0.1, attack: 0.03 }); this.tone(f / 2, 0.55, 1.8, { type: 'sawtooth', gain: 0.025 }); });
    for (let i = 0; i < 10; i++) this.tone(2093 + Math.random() * 2000, 0.6 + i * 0.07, 0.4, { gain: 0.03 });
    this.noiseBurst(0.55, 0.6, { type: 'highpass', freq: 5000, gain: 0.12 });
  }
}
