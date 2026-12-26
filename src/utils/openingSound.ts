/**
 * Web Audio API opening intro sound synthesizer for AniVora.
 * Layers a brief air riser, low-end sub impact, harmonic chime arpeggio, and warm pad decay
 * through dynamics compression and soft saturation to prevent clipping while respecting
 * browser and Android WebView autoplay policies without blocking splash transitions.
 */

type AudioContextCtor = typeof AudioContext;

let sharedAudioCtx: AudioContext | null = null;
let openingSoundPlayedInSession = false;

function getAudioContextConstructor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & { webkitAudioContext?: AudioContextCtor };
  return window.AudioContext || win.webkitAudioContext || null;
}

function getOrCreateAudioContext(): AudioContext | null {
  try {
    if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
      return sharedAudioCtx;
    }
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return null;
    sharedAudioCtx = new Ctor();
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function hasPlayedOpeningSound(): boolean {
  return openingSoundPlayedInSession;
}

export function resetOpeningSoundPlayedFlag(): void {
  openingSoundPlayedInSession = false;
}

/**
 * Synthesizes the slow-motion splash intro sting via Web Audio API.
 * - Gentle atmospheric riser across 0s..1.62s
 * - 7 D-Major pentatonic chimes synced cleanly with the slow-motion brand reveal (0.14s..1.54s)
 * - Warm sub bloom and balanced resonant pulse at t = 1.62s
 * - Lush polyphonic pad swell dissolving smoothly through ~4.4s
 */
function synthesizeOpeningSting(ctx: AudioContext): void {
  const now = ctx.currentTime + 0.012;

  // Master Dynamics Compressor + Limiter Stage
  // Ensures clean, balanced loudness with zero harsh peaks or mobile speaker clipping
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-12, now);
  compressor.knee.setValueAtTime(10, now);
  compressor.ratio.setValueAtTime(8, now);
  compressor.attack.setValueAtTime(0.004, now);
  compressor.release.setValueAtTime(0.22, now);

  const masterGain = ctx.createGain();
  masterGain.gain.setValueAtTime(0.88, now);

  masterGain.connect(compressor);
  compressor.connect(ctx.destination);

  // --------------------------------------------------------------------------
  // LAYER 1: SLOW-MOTION ATMOSPHERIC RISER & AIR SWELL (t = 0 to 1.68s)
  // --------------------------------------------------------------------------
  const tRiser = now;
  try {
    const bufferSize = Math.floor(ctx.sampleRate * 0.42);
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const output = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      output[i] = Math.random() * 2 - 1;
    }
    const noiseNode = ctx.createBufferSource();
    noiseNode.buffer = noiseBuffer;
    noiseNode.loop = true;

    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.Q.setValueAtTime(2.6, tRiser);
    noiseFilter.frequency.setValueAtTime(160, tRiser);
    noiseFilter.frequency.exponentialRampToValueAtTime(3100, tRiser + 1.62);

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, tRiser);
    noiseGain.gain.linearRampToValueAtTime(0.19, tRiser + 1.54);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, tRiser + 1.85);

    noiseNode.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(masterGain);

    noiseNode.start(tRiser);
    noiseNode.stop(tRiser + 1.90);
  } catch {
    // Fallback cleanly if buffer creation is restricted
  }

  // --------------------------------------------------------------------------
  // LAYER 2: 7 CRYSTALLINE SYLLABLE CHIMES (SLOW-MOTION A-N-I-V-O-R-A CADENCE)
  // --------------------------------------------------------------------------
  const syllableNotes = [
    { glyph: 'A1', freq: 587.33, delay: 0.14, dur: 1.45, weight: 0.21 }, // D5
    { glyph: 'N',  freq: 659.25, delay: 0.37, dur: 1.50, weight: 0.22 }, // E5
    { glyph: 'I',  freq: 739.99, delay: 0.60, dur: 1.55, weight: 0.23 }, // F#5
    { glyph: 'V',  freq: 880.00, delay: 0.83, dur: 1.65, weight: 0.25 }, // A5
    { glyph: 'O',  freq: 987.77, delay: 1.06, dur: 1.72, weight: 0.26 }, // B5
    { glyph: 'R',  freq: 1174.66, delay: 1.29, dur: 1.82, weight: 0.27 }, // D6
    { glyph: 'A2', freq: 1479.98, delay: 1.54, dur: 1.95, weight: 0.28 }, // F#6
  ];

  const chimeBus = ctx.createGain();
  const chimeHighpass = ctx.createBiquadFilter();
  chimeHighpass.type = 'highpass';
  chimeHighpass.frequency.setValueAtTime(420, now);

  chimeBus.gain.setValueAtTime(0.48, now);
  chimeBus.connect(chimeHighpass);
  chimeHighpass.connect(masterGain);

  for (const n of syllableNotes) {
    const noteStart = now + n.delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(n.freq, noteStart);

    g.gain.setValueAtTime(0.0001, noteStart);
    g.gain.linearRampToValueAtTime(n.weight, noteStart + 0.022);
    g.gain.exponentialRampToValueAtTime(0.0001, noteStart + n.dur);

    osc.connect(g);
    g.connect(chimeBus);

    osc.start(noteStart);
    osc.stop(noteStart + n.dur + 0.05);
  }

  // --------------------------------------------------------------------------
  // LAYER 3: WARM RESONANT SUB BLOOM & GENTLE PULSE (t = now + 1.62s)
  // --------------------------------------------------------------------------
  const tHit = now + 1.62;

  // 3A: Deep Resonant Sub Boom (glides smoothly from 165Hz down to 36Hz)
  const subOsc = ctx.createOscillator();
  const subGain = ctx.createGain();
  subOsc.type = 'sine';
  subOsc.frequency.setValueAtTime(165, tHit);
  subOsc.frequency.exponentialRampToValueAtTime(36, tHit + 0.58);

  subGain.gain.setValueAtTime(0.0001, tHit);
  subGain.gain.linearRampToValueAtTime(0.92, tHit + 0.028);
  subGain.gain.exponentialRampToValueAtTime(0.0001, tHit + 2.10);

  subOsc.connect(subGain);
  subGain.connect(masterGain);
  subOsc.start(tHit);
  subOsc.stop(tHit + 2.15);

  // 3B: Balanced Warm Mid Pulse (smooth transient at 260Hz -> 62Hz)
  const punchOsc = ctx.createOscillator();
  const punchGain = ctx.createGain();
  const punchFilter = ctx.createBiquadFilter();
  punchOsc.type = 'triangle';
  punchOsc.frequency.setValueAtTime(260, tHit);
  punchOsc.frequency.exponentialRampToValueAtTime(62, tHit + 0.20);

  punchFilter.type = 'lowpass';
  punchFilter.frequency.setValueAtTime(1400, tHit);

  punchGain.gain.setValueAtTime(0.0001, tHit);
  punchGain.gain.linearRampToValueAtTime(0.48, tHit + 0.016);
  punchGain.gain.exponentialRampToValueAtTime(0.0001, tHit + 0.38);

  punchOsc.connect(punchFilter);
  punchFilter.connect(punchGain);
  punchGain.connect(masterGain);
  punchOsc.start(tHit);
  punchOsc.stop(tHit + 0.42);

  // --------------------------------------------------------------------------
  // LAYER 4: WARM CINEMATIC POLYPHONIC SWELL (t = now + 1.62s to ~4.4s)
  // Low resonant string/synth pad (D2, A2, D3, F#3, A3, D4) dissolving cleanly
  // --------------------------------------------------------------------------
  const chordFilter = ctx.createBiquadFilter();
  chordFilter.type = 'lowpass';
  chordFilter.Q.setValueAtTime(1.3, tHit);
  chordFilter.frequency.setValueAtTime(2300, tHit);
  chordFilter.frequency.exponentialRampToValueAtTime(240, tHit + 2.75);

  const chordBus = ctx.createGain();
  chordBus.gain.setValueAtTime(0.0001, tHit);
  chordBus.gain.linearRampToValueAtTime(0.44, tHit + 0.18);
  chordBus.gain.setValueAtTime(0.36, tHit + 0.85);
  chordBus.gain.exponentialRampToValueAtTime(0.0001, tHit + 2.75);

  chordFilter.connect(chordBus);
  chordBus.connect(masterGain);

  const warmVoices: Array<{ freq: number; detune: number; type: OscillatorType; weight: number }> = [
    { freq: 73.42, detune: -4, type: 'sawtooth', weight: 0.17 }, // D2
    { freq: 110.0, detune: 3, type: 'sawtooth', weight: 0.16 },  // A2
    { freq: 146.83, detune: -3, type: 'triangle', weight: 0.21 },// D3
    { freq: 146.83, detune: 4, type: 'sawtooth', weight: 0.15 }, // D3
    { freq: 185.0, detune: 2, type: 'triangle', weight: 0.14 },  // F#3
    { freq: 220.0, detune: -2, type: 'triangle', weight: 0.13 }, // A3
    { freq: 293.66, detune: 5, type: 'sine', weight: 0.11 },     // D4
  ];

  for (const voice of warmVoices) {
    const osc = ctx.createOscillator();
    const vGain = ctx.createGain();
    osc.type = voice.type;
    osc.frequency.setValueAtTime(voice.freq, tHit);
    osc.detune.setValueAtTime(voice.detune, tHit);
    vGain.gain.setValueAtTime(voice.weight, tHit);

    osc.connect(vGain);
    vGain.connect(chordFilter);

    osc.start(tHit);
    osc.stop(tHit + 2.85);
  }
}

/**
 * Synthesizes a crisp, gentle profile selection feedback cue on user tap.
 */
function synthesizeProfileSelectChime(ctx: AudioContext): void {
  const now = ctx.currentTime + 0.008;
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.32, now);
  master.connect(ctx.destination);

  const notes = [
    { freq: 523.25, start: 0, dur: 0.16 }, // C5
    { freq: 659.25, start: 0.05, dur: 0.24 }, // E5
    { freq: 783.99, start: 0.10, dur: 0.32 }, // G5
  ];

  for (const n of notes) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(n.freq, now + n.start);
    g.gain.setValueAtTime(0.0001, now + n.start);
    g.gain.linearRampToValueAtTime(0.48, now + n.start + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
    osc.connect(g);
    g.connect(master);
    osc.start(now + n.start);
    osc.stop(now + n.start + n.dur + 0.03);
  }
}

/**
 * Attempts to play the signature AniVora opening sound immediately.
 * Returns true if audio actually played, or false if autoplay policy kept AudioContext suspended.
 * Never throws console or runtime errors.
 */
export async function tryPlayAnivoraOpeningSound(): Promise<boolean> {
  if (openingSoundPlayedInSession) return true;
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return false;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    if (ctx.state !== 'running') {
      return false;
    }
    openingSoundPlayedInSession = true;
    synthesizeOpeningSting(ctx);
    return true;
  } catch {
    return false;
  }
}

/**
 * Plays a gentle profile selection cue on user tap — or triggers the full opening sting
 * if browser/WebView autoplay had previously blocked unmuted playback during the logo reveal.
 */
export async function playProfileSelectionFeedbackSound(): Promise<void> {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    if (ctx.state !== 'running') return;

    if (!openingSoundPlayedInSession) {
      openingSoundPlayedInSession = true;
      synthesizeOpeningSting(ctx);
    } else {
      synthesizeProfileSelectChime(ctx);
    }
  } catch {
    // silently ignore blocked or unsupported audio environments
  }
}
