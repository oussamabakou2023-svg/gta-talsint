import data from "./lines.json";

export type LineId = keyof typeof data.lines;

export const lineInfo = (id: LineId) => {
  const [speaker, text] = data.lines[id] as string[];
  const sp = (data.speakers as Record<string, { name: string }>)[speaker];
  return { speaker, name: sp?.name ?? (speaker === "womanp" ? "امرأة" : "رجل"), text };
};

const SFX = ["ambient", "cafe", "cheer", "chime", "crash", "crowd", "dog", "farm", "horn", "pop", "thud", "wind"];

export class GameAudio {
  ctx: AudioContext;
  private master: GainNode;
  private sfxBus: GainNode;
  private voiceBus: GainNode;
  private musicBus: GainNode;
  private buffers = new Map<string, AudioBuffer>();
  private voiceSrc: AudioBufferSourceNode | null = null;
  private loops = new Map<string, GainNode>();
  private engine?: { o1: OscillatorNode; o2: OscillatorNode; f: BiquadFilterNode; g: GainNode };
  private siren?: { g: GainNode };
  private noise: AudioBuffer;
  private nextBeat = 0;
  private step = 0;
  private musicTimer = 0;
  intensity = 0; // 0 = calm, 1 = action

  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.sfxBus = this.bus(0.8);
    this.voiceBus = this.bus(1.25);
    this.musicBus = this.bus(0.3);
    this.noise = this.ctx.createBuffer(1, this.ctx.sampleRate, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }

  private bus(v: number) {
    const g = this.ctx.createGain();
    g.gain.value = v;
    g.connect(this.master);
    return g;
  }

  setVolumes(music: number, sfx: number, voice: number) {
    this.musicBus.gain.value = music * 0.6;
    this.sfxBus.gain.value = sfx;
    this.voiceBus.gain.value = voice * 1.5;
  }

  async load(onStep: () => void) {
    const files = [
      ...SFX.map((n) => [n, `./sfx/${n}.mp3`]),
      ...Object.keys(data.lines).map((n) => ["v_" + n, `./voice/${n}.mp3`]),
    ];
    await Promise.all(
      files.map(async ([name, url]) => {
        try {
          const res = await fetch(url);
          this.buffers.set(name, await this.ctx.decodeAudioData(await res.arrayBuffer()));
        } catch {
          console.warn("audio missing", url);
        }
        onStep();
      }),
    );
  }

  static get fileCount() {
    return SFX.length + Object.keys(data.lines).length;
  }

  resume() {
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }
  suspend() {
    void this.ctx.suspend();
  }

  play(name: string, vol = 1, rate = 1) {
    const b = this.buffers.get(name);
    if (!b) return;
    const s = this.ctx.createBufferSource();
    s.buffer = b;
    s.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = vol;
    s.connect(g).connect(this.sfxBus);
    s.start();
  }

  loop(name: string, vol: number) {
    let g = this.loops.get(name);
    if (!g) {
      const b = this.buffers.get(name);
      if (!b) return;
      const s = this.ctx.createBufferSource();
      s.buffer = b;
      s.loop = true;
      g = this.ctx.createGain();
      g.gain.value = 0;
      s.connect(g).connect(this.sfxBus);
      s.start();
      this.loops.set(name, g);
    }
    g.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.4);
  }

  /** plays a voice line, returns its duration in seconds */
  voice(id: LineId): number {
    this.stopVoice();
    const b = this.buffers.get("v_" + id);
    if (!b) return 2 + lineInfo(id).text.length * 0.05;
    const s = this.ctx.createBufferSource();
    s.buffer = b;
    s.connect(this.voiceBus);
    s.start();
    this.voiceSrc = s;
    return b.duration;
  }

  stopVoice() {
    try {
      this.voiceSrc?.stop();
    } catch {
      /* already stopped */
    }
    this.voiceSrc = null;
  }

  private burst(dur: number, freq: number, vol: number, type: BiquadFilterType = "bandpass", bus = this.sfxBus, when = this.ctx.currentTime) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + dur);
    s.connect(f).connect(g).connect(bus);
    s.start(when, Math.random() * 0.5, dur + 0.02);
  }

  private tone(freq: number, dur: number, vol: number, type: OscillatorType, bus: GainNode, when: number, endFreq = freq) {
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, when);
    o.frequency.exponentialRampToValueAtTime(endFreq, when + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(vol, when + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    o.connect(g).connect(bus);
    o.start(when);
    o.stop(when + dur + 0.05);
  }

  kick(power = 1) {
    const t = this.ctx.currentTime;
    this.tone(150, 0.16, 0.9 * power, "sine", this.sfxBus, t, 55);
    this.burst(0.06, 1800, 0.5 * power);
  }
  step_(run: boolean) {
    this.burst(0.07, 500 + Math.random() * 300, run ? 0.2 : 0.11, "lowpass");
  }
  whistle() {
    const t = this.ctx.currentTime;
    for (const [at, d] of [[0, 0.18], [0.25, 0.6]]) {
      this.tone(2350, d, 0.18, "square", this.sfxBus, t + at);
      this.tone(2420, d, 0.12, "sine", this.sfxBus, t + at);
    }
  }

  setEngine(on: boolean, speed = 0, throttle = 0) {
    if (!this.engine) {
      if (!on) return;
      const o1 = this.ctx.createOscillator();
      const o2 = this.ctx.createOscillator();
      o1.type = "sawtooth";
      o2.type = "square";
      const f = this.ctx.createBiquadFilter();
      f.type = "lowpass";
      const g = this.ctx.createGain();
      g.gain.value = 0;
      o1.connect(f);
      o2.connect(f);
      f.connect(g).connect(this.sfxBus);
      o1.start();
      o2.start();
      this.engine = { o1, o2, f, g };
    }
    const t = this.ctx.currentTime;
    const s = Math.abs(speed);
    const gear = Math.min(3, Math.floor(s / 9));
    const rpm = 42 + (s - gear * 9) * 7 + gear * 9 + throttle * 8;
    this.engine.o1.frequency.setTargetAtTime(rpm, t, 0.08);
    this.engine.o2.frequency.setTargetAtTime(rpm * 0.502, t, 0.08);
    this.engine.f.frequency.setTargetAtTime(220 + rpm * 4 + throttle * 250, t, 0.1);
    this.engine.g.gain.setTargetAtTime(on ? 0.07 + throttle * 0.05 : 0, t, 0.15);
  }

  setSiren(vol: number) {
    if (!this.siren) {
      if (vol <= 0) return;
      const o = this.ctx.createOscillator();
      const lfo = this.ctx.createOscillator();
      const depth = this.ctx.createGain();
      lfo.frequency.value = 0.9;
      depth.gain.value = 260;
      o.frequency.value = 880;
      o.type = "triangle";
      lfo.connect(depth).connect(o.frequency);
      const g = this.ctx.createGain();
      g.gain.value = 0;
      o.connect(g).connect(this.sfxBus);
      o.start();
      lfo.start();
      this.siren = { g };
    }
    this.siren.g.gain.setTargetAtTime(vol, this.ctx.currentTime, 0.2);
  }

  /** original generative score: desert bass, hand percussion and a plucked melody */
  startMusic() {
    if (this.musicTimer) return;
    this.nextBeat = this.ctx.currentTime + 0.1;
    const scale = [0, 2, 3, 7, 9, 12, 14, 15];
    const bass = [0, -1, 0, 3, -1, 0, -5, -1, 0, -1, 3, -1, -2, -1, -5, -1];
    const hz = (semi: number) => 110 * Math.pow(2, semi / 12);
    this.musicTimer = window.setInterval(() => {
      if (this.ctx.state !== "running") return;
      while (this.nextBeat < this.ctx.currentTime + 0.25) {
        const t = this.nextBeat;
        const s = this.step % 16;
        const bar = Math.floor(this.step / 16) % 8;
        const b = bass[s];
        if (b !== -1) this.tone(hz(b - 12), 0.4, 0.5, "triangle", this.musicBus, t);
        if (s % 2 === 0 || this.intensity > 0.5) this.burst(0.04, 6500, s % 4 === 2 ? 0.2 : 0.08, "highpass", this.musicBus, t);
        if (s % 8 === 0) this.tone(95, 0.22, 0.7, "sine", this.musicBus, t, 45);
        if (s === 6 || s === 14 || (this.intensity > 0.5 && s % 4 === 2)) this.burst(0.12, 900, 0.3, "bandpass", this.musicBus, t);
        if (bar >= 2 && (s * 7 + bar * 3) % 5 === 0) {
          const n = scale[(s * 3 + bar * 5) % scale.length];
          this.tone(hz(n + 12), 0.5, 0.16, "sawtooth", this.musicBus, t);
          this.tone(hz(n + 12) * 1.005, 0.7, 0.12, "sine", this.musicBus, t);
        }
        this.step++;
        this.nextBeat += this.intensity > 0.5 ? 0.13 : 0.19;
      }
    }, 80);
  }

  dispose() {
    clearInterval(this.musicTimer);
    void this.ctx.close();
  }
}
