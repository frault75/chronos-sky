import { clamp, smoothstep } from './math.ts';

type Mood = 'home' | 'past' | 'future' | 'broken';

/**
 * The score: one six-note chord [Hz] per mood, from bass to top. Neighbouring chords share notes
 * or move by a step, so that the strings glide instead of jumping.
 */
const CHORDS: Record<Mood, number[]> = {
  home: [55, 110, 164.81, 246.94, 277.18, 329.63], //     A add9: calm, open
  past: [46.25, 92.5, 164.81, 220, 277.18, 329.63], //    F sharp minor 7: distant, nostalgic
  future: [73.42, 110, 185, 220, 277.18, 329.63], //      D major 9: wonder
  broken: [43.65, 87.31, 164.81, 246.94, 329.63, 349.23], // F major 7 sharp 11, E against F: tension
};
const LEVELS = [0.11, 0.17, 0.19, 0.18, 0.15, 0.13];
/** Bell notes that fit the first three chords. */
const BELLS = [659.26, 739.99, 880, 1108.73, 1318.51];
/** From this epoch on [Myr], the Big Dipper can no longer be recognised. */
const BREAK = 0.35;
const LEVEL = 0.95;

/**
 * An adaptive score, synthesised live: no audio files. String chords follow the epoch, a wind and
 * a high shimmer rise with the speed of time, a deep hit marks the break-up of the constellations.
 * Works on any BaseAudioContext, so that it can also be rendered offline.
 */
export class Ambience {
  private readonly ctx: BaseAudioContext;
  private readonly master: GainNode;
  private readonly filters: BiquadFilterNode[] = [];
  private readonly pad: GainNode;
  private readonly shimmer: GainNode;
  private readonly winds: BiquadFilterNode[] = [];
  private readonly windGain: GainNode;
  private readonly reverb: AudioNode;
  private readonly dry: GainNode;
  private readonly echo: DelayNode;
  /** One entry per oscillator; `note` is its index in the chord. */
  private readonly strings: { osc: OscillatorNode; note: number; octave: number; detune: number }[] = [];
  private mood: Mood = 'home';
  private nextBell = 0;
  private nextHit = 0;
  private hushUntil = 0;

  constructor(ctx: BaseAudioContext) {
    this.ctx = ctx;

    // Mix bus: clean lows, gentle tape-like saturation, glue compression.
    this.master = this.gain(0);
    const rumble = this.filter('highpass', 32, 0.7);
    const mud = this.filter('peaking', 240, 0.9);
    mud.gain.value = -3;
    const airBand = this.filter('highshelf', 4500, 0.7);
    airBand.gain.value = 3;
    const tape = ctx.createWaveShaper();
    tape.curve = Float32Array.from({ length: 2049 }, (_, i) => Math.tanh(1.25 * (i / 1024 - 1)) / 1.25);
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -16;
    glue.knee.value = 14;
    glue.ratio.value = 3;
    glue.attack.value = 0.03;
    glue.release.value = 0.35;
    this.master.connect(rumble).connect(mud).connect(airBand).connect(tape).connect(glue).connect(ctx.destination);
    this.dry = this.gain(1);
    this.dry.connect(this.master);

    // A large, dark hall. The low cut keeps the bass out of it, or the tail would turn to mud.
    const hall = ctx.createConvolver();
    hall.buffer = this.hall(4.2);
    const send = this.filter('highpass', 180, 0.7);
    send.connect(hall).connect(this.gain(0.9)).connect(this.master);
    this.reverb = send;

    // Echoes that bounce between left and right, for the bells.
    this.echo = ctx.createDelay(2);
    this.echo.delayTime.value = 0.46;
    const other = ctx.createDelay(2);
    other.delayTime.value = 0.46;
    const left = this.pan(-0.7), right = this.pan(0.7), back = this.gain(0.42), across = this.gain(0.65);
    this.echo.connect(left).connect(this.reverb);
    this.echo.connect(across).connect(other).connect(right).connect(this.reverb);
    other.connect(back).connect(this.echo);

    // String section: three detuned saws per note through a steep, slowly moving low-pass.
    const warm = this.filter('lowpass', 520, 0.6), warm2 = this.filter('lowpass', 900, 0.5);
    this.filters.push(warm, warm2);
    warm.connect(warm2);
    this.pad = this.gain(0.3);
    warm2.connect(this.pad);
    this.pad.connect(this.dry);
    this.pad.connect(this.gain(0.6)).connect(this.reverb);
    this.shimmer = this.gain(0);
    const thin = this.filter('highpass', 500, 0.6);
    this.shimmer.connect(thin).connect(this.reverb);
    LEVELS.forEach((level, note) => {
      const swell = this.gain(level);
      // Each player breathes at a different pace, so that the pad never loops audibly.
      this.lfo(0.05 + note * 0.017, level * 0.38, swell.gain);
      swell.connect(warm);
      if (note === 0) {
        this.string(note, 1, 0, 'sine', 0.9, swell); // solid mono sub
        this.string(note, 2, 0, 'triangle', 0.25, swell);
        return;
      }
      const width = 0.25 + note * 0.12;
      this.string(note, 1, -9, 'sawtooth', 0.36, swell, -width);
      this.string(note, 1, 1, 'sawtooth', 0.36, swell, 0);
      this.string(note, 1, 8, 'sawtooth', 0.36, swell, width);
      if (note >= 3) {
        const glass = this.gain(0.07);
        this.lfo(0.11 + note * 0.03, 0.05, glass.gain);
        glass.connect(this.shimmer);
        this.string(note, 2, -5, 'sawtooth', 1, glass, -0.8);
        this.string(note, 4, 6, 'sine', 0.6, glass, 0.8);
      }
    });

    // Wind: the same noise through two moving bands, one per side.
    const air = ctx.createBufferSource();
    air.buffer = this.noise(6, (_, i) => Math.min(1, i / 2000)); // no click at the loop point
    air.loop = true;
    this.windGain = this.gain(0);
    for (const side of [-0.75, 0.75]) {
      const band = this.filter('bandpass', 300, 1.4);
      this.lfo(side < 0 ? 0.13 : 0.19, 500, band.detune);
      air.connect(band).connect(this.pan(side)).connect(this.windGain);
      this.winds.push(band);
    }
    this.windGain.connect(this.dry);
    this.windGain.connect(this.gain(0.7)).connect(this.reverb);
    air.start();
  }

  /** Fade everything in or out. */
  fade(on: boolean, at = this.ctx.currentTime): void {
    this.master.gain.setTargetAtTime(on ? LEVEL : 0, at, on ? 0.8 : 0.15);
    this.nextBell = at + 1.2;
  }

  /** Follow the scene: epoch in Myr and `motion` in [0, 1]. Called about ten times per second. */
  update(time: number, motion: number, at = this.ctx.currentTime): void {
    const m = clamp(motion, 0, 1);
    const age = Math.abs(time);
    // Racing through today on the way from past to future is not a homecoming.
    const settled = age < 0.012 && (m < 0.7 || this.mood === 'home');
    const mood: Mood = age > BREAK ? 'broken' : settled ? 'home' : time < 0 ? 'past' : 'future';
    if (mood !== this.mood) this.enter(mood, at);

    // Beyond the break, the players also lose each other's pitch.
    const strain = smoothstep(Math.log10(BREAK), 1.2, Math.log10(age + 1e-6));
    for (const s of this.strings) {
      if (s.note > 0) s.osc.detune.setTargetAtTime(s.detune * (1 + strain * 4), at, 0.5);
    }
    this.filters[0]!.frequency.setTargetAtTime(520 + 1500 * m + 350 * strain, at, 0.45);
    this.filters[1]!.frequency.setTargetAtTime(900 + 2600 * m + 500 * strain, at, 0.45);
    // Dynamics: quiet at rest, swelling with speed, and hollow for a moment after the hit.
    const hush = at < this.hushUntil;
    this.pad.gain.setTargetAtTime(hush ? 0.10 : 0.30 + 0.62 * m, at, hush ? 0.12 : 0.7);
    this.shimmer.gain.setTargetAtTime(hush ? 0.1 : 0.16 + 0.9 * m, at, 0.5);
    this.winds[0]!.frequency.setTargetAtTime(300 + 1300 * m, at, 0.35);
    this.winds[1]!.frequency.setTargetAtTime(380 + 1700 * m, at, 0.4);
    this.windGain.gain.setTargetAtTime(hush ? 0.01 : 0.008 + 0.30 * m * m, at, hush ? 0.1 : 0.35);

    if (at >= this.nextBell) {
      if (this.mood !== 'broken') this.bell(BELLS[Math.floor(Math.random() * BELLS.length)]!, at, 0.05);
      this.nextBell = at + 2.2 + Math.random() * 3.2;
    }
  }

  private enter(mood: Mood, at: number): void {
    const before = this.mood;
    this.mood = mood;
    for (const s of this.strings) {
      s.osc.frequency.setTargetAtTime(CHORDS[mood][s.note]! * s.octave, at, 0.16 + s.note * 0.05);
    }
    if (mood === 'broken' && at > this.nextHit) {
      this.hit(at);
      this.hushUntil = at + 1.6;
      this.nextHit = at + 6; // scrubbing back and forth must not turn into drumming
    } else if (mood === 'home' && before !== 'home') {
      // Coming home: a slow rising arpeggio.
      [440, 554.37, 659.26, 987.77].forEach((f, i) => this.bell(f, at + 0.25 + i * 0.23, 0.05));
      this.nextBell = at + 4;
    }
  }

  /** Cinematic low hit: a falling sub, a soft thump of noise and a long tail in the hall. */
  private hit(at: number): void {
    const { ctx } = this;
    const sub = ctx.createOscillator(), body = this.gain(0);
    sub.frequency.setValueAtTime(118, at);
    sub.frequency.exponentialRampToValueAtTime(38, at + 0.5);
    body.gain.setValueAtTime(0, at);
    body.gain.linearRampToValueAtTime(0.95, at + 0.012);
    body.gain.exponentialRampToValueAtTime(1e-4, at + 2.8);
    sub.connect(body).connect(this.dry);
    body.connect(this.reverb);
    sub.start(at);
    sub.stop(at + 2.9);
    const burst = ctx.createBufferSource(), tone = this.filter('lowpass', 1400, 0.5), level = this.gain(0.9);
    burst.buffer = this.noise(0.9, (t) => (1 - t) ** 5);
    tone.frequency.setValueAtTime(1400, at);
    tone.frequency.exponentialRampToValueAtTime(120, at + 0.7);
    burst.connect(tone).connect(level);
    level.connect(this.dry);
    level.connect(this.reverb);
    burst.start(at);
  }

  /** Two-operator FM bell: glassy at the start, almost pure at the end. */
  private bell(frequency: number, at: number, level: number): void {
    const { ctx } = this;
    const carrier = ctx.createOscillator(), modulator = ctx.createOscillator();
    const depth = this.gain(0), envelope = this.gain(0), place = this.pan(Math.random() * 1.2 - 0.6);
    carrier.frequency.value = frequency;
    modulator.frequency.value = frequency * 3.51;
    depth.gain.setValueAtTime(frequency * 1.5, at);
    depth.gain.exponentialRampToValueAtTime(1, at + 0.7);
    envelope.gain.setValueAtTime(0, at);
    envelope.gain.linearRampToValueAtTime(level, at + 0.008);
    envelope.gain.exponentialRampToValueAtTime(1e-4, at + 3);
    modulator.connect(depth).connect(carrier.frequency);
    carrier.connect(envelope).connect(place);
    place.connect(this.gain(0.5)).connect(this.dry);
    place.connect(this.reverb);
    place.connect(this.gain(0.5)).connect(this.echo);
    for (const osc of [carrier, modulator]) {
      osc.start(at);
      osc.stop(at + 3.1);
    }
  }

  // ---- small building blocks ----

  private gain(value: number): GainNode {
    const node = this.ctx.createGain();
    node.gain.value = value;
    return node;
  }

  private pan(value: number): StereoPannerNode {
    const node = this.ctx.createStereoPanner();
    node.pan.value = value;
    return node;
  }

  private filter(type: BiquadFilterType, frequency: number, q: number): BiquadFilterNode {
    const node = this.ctx.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    return node;
  }

  private lfo(rate: number, depth: number, target: AudioParam): void {
    const osc = this.ctx.createOscillator();
    osc.frequency.value = rate;
    osc.connect(this.gain(depth)).connect(target);
    osc.start();
  }

  private string(
    note: number, octave: number, detune: number, type: OscillatorType, level: number, to: AudioNode, pan = 0,
  ): void {
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = CHORDS.home[note]! * octave;
    osc.detune.value = detune;
    osc.connect(this.gain(level)).connect(this.pan(pan)).connect(to);
    osc.start();
    this.strings.push({ osc, note, octave, detune });
  }

  private noise(seconds: number, shape: (t: number, i: number) => number): AudioBuffer {
    const { ctx } = this;
    const length = Math.floor(seconds * ctx.sampleRate);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * shape(i / length, i);
    return buffer;
  }

  /** Hall impulse response: independent sides, a short pre-delay, and highs that die away first. */
  private hall(seconds: number): AudioBuffer {
    const { ctx } = this;
    const length = Math.floor(seconds * ctx.sampleRate), start = Math.floor(0.028 * ctx.sampleRate);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const data = buffer.getChannelData(c);
      let low = 0;
      for (let i = start; i < length; i++) {
        const t = (i - start) / (length - start);
        low += ((Math.random() * 2 - 1) - low) * (0.62 * Math.exp(-3.2 * t) + 0.035);
        data[i] = low * Math.min(1, (i - start) / (0.02 * ctx.sampleRate)) * Math.exp(-5.2 * t) * (1 - t);
      }
    }
    return buffer;
  }
}

const STORAGE_KEY = 'chronos-sky:sound';

/**
 * Turns the ambience on and off. Browsers only allow sound after a click, so nothing is created
 * before that. The visitor's choice is remembered.
 */
export class Sound {
  on = false;
  private ctx: AudioContext | null = null;
  private ambience: Ambience | null = null;
  private suspendTimer = 0;
  private lastTime = 0;

  /** Did the visitor switch the sound off on an earlier visit? */
  get refused(): boolean {
    try {
      return localStorage.getItem(STORAGE_KEY) === 'off';
    } catch {
      return false; // storage is blocked in some private modes
    }
  }

  /** Must run inside a click or key handler when turning on. */
  set(on: boolean, remember: boolean): void {
    if (remember) {
      try {
        localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off');
      } catch { /* see above */ }
    }
    if (on === this.on) return;
    this.on = on;
    clearTimeout(this.suspendTimer);
    if (on) {
      if (!this.ctx) {
        // Respect the iPhone's silent switch, and mix with music that is already playing.
        const session = (navigator as { audioSession?: { type: string } }).audioSession;
        if (session) session.type = 'ambient';
        this.ctx = new AudioContext();
        this.ambience = new Ambience(this.ctx);
      }
      void this.ctx.resume();
      this.ambience!.fade(true);
    } else if (this.ctx) {
      this.ambience!.fade(false);
      const ctx = this.ctx;
      this.suspendTimer = window.setTimeout(() => void ctx.suspend(), 900); // saves battery
    }
  }

  /** Pause with the tab; phones also interrupt audio for calls, so this is the way back too. */
  setVisible(visible: boolean): void {
    if (!this.ctx || !this.on) return;
    void (visible ? this.ctx.resume() : this.ctx.suspend());
  }

  /** `travel` is the camera's speed on a 0 to 1 scale. */
  update(time: number, travel: number, dt: number): void {
    // Speed of time on a logarithmic scale, so that thousands and millions of years both count.
    const position = Math.log10(1 + Math.abs(time) / 0.01) * Math.sign(time);
    const speed = dt > 0 ? Math.abs(position - this.lastTime) / dt : 0;
    this.lastTime = position;
    if (!this.on || this.ctx?.state !== 'running') return;
    this.ambience!.update(time, 1 - Math.exp(-2.2 * speed) + 0.6 * travel);
  }
}
