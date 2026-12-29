// Lightweight procedural twin-turboshaft sound. No audio files to download.

export class SimAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private engGain: GainNode | null = null;
  private osc1: OscillatorNode | null = null;
  private osc2: OscillatorNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private noiseGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private lfo: OscillatorNode | null = null;
  private lfoDepth: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private started = false;
  muted = false;
  private targetVolume = 0;

  init(): void {
    if (this.started) {
      void this.ctx?.resume();
      return;
    }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    try {
      const ctx = new AC();
      this.ctx = ctx;
      this.started = true;
      this.master = ctx.createGain();
      this.master.gain.value = 0;
      this.master.connect(ctx.destination);

      // Engine core drone: two slightly detuned sawtooths into a low-pass filter.
      this.engFilter = ctx.createBiquadFilter();
      this.engFilter.type = 'lowpass'; this.engFilter.frequency.value = 420; this.engFilter.Q.value = 0.8;
      this.engGain = ctx.createGain(); this.engGain.gain.value = 0.1;
      this.osc1 = ctx.createOscillator(); this.osc1.type = 'sawtooth'; this.osc1.frequency.value = 72;
      this.osc2 = ctx.createOscillator(); this.osc2.type = 'triangle'; this.osc2.frequency.value = 108;
      this.osc1.connect(this.engFilter); this.osc2.connect(this.engFilter);
      this.engFilter.connect(this.engGain); this.engGain.connect(this.master);
      this.osc1.start(); this.osc2.start();

      // Noise buffer
      const len = Math.floor(ctx.sampleRate * 2);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;

      // Rotor wash: band-passed noise, amplitude modulated at blade-pass frequency.
      const noise = ctx.createBufferSource(); noise.buffer = buf; noise.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 170; bp.Q.value = 0.55;
      this.noiseGain = ctx.createGain(); this.noiseGain.gain.value = 0.035;
      noise.connect(bp); bp.connect(this.noiseGain); this.noiseGain.connect(this.master);
      noise.start();
      this.lfo = ctx.createOscillator(); this.lfo.type = 'sine'; this.lfo.frequency.value = 19.5;
      this.lfoDepth = ctx.createGain(); this.lfoDepth.gain.value = 0.028;
      this.lfo.connect(this.lfoDepth); this.lfoDepth.connect(this.noiseGain.gain);
      this.lfo.start();

      // Wind noise: high-passed noise that rises with airspeed.
      const wind = ctx.createBufferSource(); wind.buffer = buf; wind.loop = true; wind.playbackRate.value = 1.37;
      this.windFilter = ctx.createBiquadFilter(); this.windFilter.type = 'bandpass'; this.windFilter.frequency.value = 750; this.windFilter.Q.value = 0.35;
      this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
      wind.connect(this.windFilter); this.windFilter.connect(this.windGain); this.windGain.connect(this.master);
      wind.start();
    } catch {
      this.started = false;
    }
  }

  setActive(active: boolean): void {
    if (!this.ctx || !this.master) return;
    this.targetVolume = active && !this.muted ? 0.3 : 0;
    this.master.gain.setTargetAtTime(this.targetVolume, this.ctx.currentTime, 0.25);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.master) {
      const v = this.muted ? 0 : this.targetVolume / 0.3 * 0.3;
      this.master.gain.setTargetAtTime(this.muted ? 0 : v || 0.3, this.ctx.currentTime, 0.12);
    }
  }

  update(power: number, airspeedMs: number, tiltUp: boolean, active: boolean): void {
    if (!this.ctx || !this.started) return;
    const t = this.ctx.currentTime;
    const p = Math.max(0, Math.min(1, power));
    const v = Math.max(0, Math.min(1, airspeedMs / 140));
    if (this.osc1) this.osc1.frequency.setTargetAtTime(58 + p * 28 + v * 22, t, 0.15);
    if (this.osc2) this.osc2.frequency.setTargetAtTime(87 + p * 44 + v * 31, t, 0.15);
    if (this.engFilter) this.engFilter.frequency.setTargetAtTime(240 + p * 620 + v * 500, t, 0.15);
    if (this.engGain) this.engGain.gain.setTargetAtTime(active ? 0.05 + p * 0.07 : 0.0, t, 0.2);
    if (this.noiseGain) this.noiseGain.gain.setTargetAtTime(active ? (tiltUp ? 0.075 : 0.042) + p * 0.045 : 0, t, 0.2);
    if (this.lfo) this.lfo.frequency.setTargetAtTime(tiltUp ? 19.5 + p * 1.8 : 16.5 + p * 1.2, t, 0.2);
    if (this.windGain) this.windGain.gain.setTargetAtTime(active ? v * v * 0.12 : 0, t, 0.2);
    if (this.windFilter) this.windFilter.frequency.setTargetAtTime(500 + v * 900, t, 0.2);
  }

  private tone(freq: number, start: number, dur: number, vol: number, type: OscillatorType = 'sine'): void {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0, start);
    g.gain.linearRampToValueAtTime(vol, start + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    o.connect(g); g.connect(ctx.destination);
    o.start(start); o.stop(start + dur + 0.03);
  }

  beep(): void {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    this.tone(880, t, 0.11, 0.06, 'square');
  }

  success(): void {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    this.tone(523, t, 0.22, 0.08, 'triangle');
    this.tone(659, t + 0.16, 0.22, 0.08, 'triangle');
    this.tone(784, t + 0.32, 0.42, 0.09, 'triangle');
  }

  crash(): void {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuffer;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(1100, t); f.frequency.exponentialRampToValueAtTime(90, t + 0.8);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.4, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
    src.connect(f); f.connect(g); g.connect(ctx.destination); src.start(t); src.stop(t + 0.95);
  }

  click(): void {
    if (!this.ctx || this.muted) return;
    this.tone(1500, this.ctx.currentTime, 0.035, 0.025, 'square');
  }
}
