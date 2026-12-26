export type EqPresetId = 'flat' | 'voice' | 'cinema' | 'bass' | 'loud' | 'custom';

export interface EqBandConfig {
  id: string;
  frequency: number;
  label: string;
  type: BiquadFilterType;
  gainDb: number;
}

export interface AudioBoostSettings {
  volumePercent: number; // 0 to 200
  preset: EqPresetId;
  bands: [number, number, number, number, number]; // dB for 60Hz, 230Hz, 910Hz, 3.6kHz, 14kHz
  compressorEnabled: boolean;
}

export const EQ_BAND_META: Array<{
  id: string;
  frequency: number;
  label: string;
  type: BiquadFilterType;
}> = [
  { id: 'sub', frequency: 60, label: '60Hz', type: 'lowshelf' },
  { id: 'bass', frequency: 230, label: '230Hz', type: 'peaking' },
  { id: 'mid', frequency: 910, label: '910Hz', type: 'peaking' },
  { id: 'presence', frequency: 3600, label: '3.6k', type: 'peaking' },
  { id: 'treble', frequency: 14000, label: '14kHz', type: 'highshelf' },
];

export const EQ_PRESETS: Record<
  Exclude<EqPresetId, 'custom'>,
  { label: string; bands: [number, number, number, number, number] }
> = {
  flat: { label: 'Flat', bands: [0, 0, 0, 0, 0] },
  voice: { label: 'Voice Clarity', bands: [-2, 1, 5, 6, 3] },
  cinema: { label: 'Cinema', bands: [4, 2, 1, 3, 4] },
  bass: { label: 'Bass Boost', bands: [7, 5, 1, 0, 1] },
  loud: { label: 'Loud & Clear', bands: [2, 3, 5, 6, 4] },
};

const AUDIO_SETTINGS_STORAGE_KEY = 'anivora_player_audio_eq_v1';

export const DEFAULT_AUDIO_BOOST_SETTINGS: AudioBoostSettings = {
  volumePercent: 100,
  preset: 'flat',
  bands: [0, 0, 0, 0, 0],
  compressorEnabled: true,
};

export function loadSavedAudioBoostSettings(): AudioBoostSettings {
  if (typeof window === 'undefined') return DEFAULT_AUDIO_BOOST_SETTINGS;
  try {
    const raw = localStorage.getItem(AUDIO_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_AUDIO_BOOST_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AudioBoostSettings>;
    const volumePercent = Math.max(
      0,
      Math.min(200, Math.round(Number(parsed.volumePercent ?? 100)))
    );
    const preset: EqPresetId =
      parsed.preset &&
      ['flat', 'voice', 'cinema', 'bass', 'loud', 'custom'].includes(parsed.preset)
        ? (parsed.preset as EqPresetId)
        : 'flat';
    const rawBands = Array.isArray(parsed.bands) && parsed.bands.length === 5
      ? parsed.bands
      : [0, 0, 0, 0, 0];
    const bands = rawBands.map((v) =>
      Math.max(-12, Math.min(12, Math.round(Number(v) || 0)))
    ) as [number, number, number, number, number];
    const compressorEnabled =
      typeof parsed.compressorEnabled === 'boolean' ? parsed.compressorEnabled : true;
    return { volumePercent, preset, bands, compressorEnabled };
  } catch {
    return DEFAULT_AUDIO_BOOST_SETTINGS;
  }
}

export function saveAudioBoostSettings(settings: AudioBoostSettings): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(AUDIO_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore quota errors
  }
}

export function isSameOriginOrBlobMedia(url: string): boolean {
  if (!url) return false;
  if (url.startsWith('blob:') || url.startsWith('data:') || url.startsWith('/')) {
    return true;
  }
  if (typeof window === 'undefined') return false;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.origin === window.location.origin;
  } catch {
    return false;
  }
}

export async function probeMediaCorsSupport(url: string, timeoutMs = 1500): Promise<boolean> {
  if (!url) return false;
  if (isSameOriginOrBlobMedia(url)) return true;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      mode: 'cors',
      credentials: 'omit',
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok || res.type === 'cors';
  } catch {
    clearTimeout(timer);
    // Some CDNs reject HEAD while allowing ranged GET with CORS
    const getController = new AbortController();
    const getTimer = setTimeout(() => getController.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        headers: { Range: 'bytes=0-0' },
        signal: getController.signal,
      });
      clearTimeout(getTimer);
      try {
        await res.body?.cancel();
      } catch {
        // ignore cancel error
      }
      return res.ok || res.status === 206 || res.type === 'cors';
    } catch {
      clearTimeout(getTimer);
      return false;
    }
  }
}

type AudioContextCtor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext || win.webkitAudioContext || null;
}

export class VideoAudioBoosterEngine {
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private attachedVideo: HTMLVideoElement | null = null;
  private eqFilters: BiquadFilterNode[] = [];
  private gainNode: GainNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private compressorBypassed = false;
  private lastApplied: AudioBoostSettings = { ...DEFAULT_AUDIO_BOOST_SETTINGS };

  public isAttached(): boolean {
    return Boolean(this.audioCtx && this.sourceNode && this.gainNode);
  }

  public isAttachedTo(video: HTMLVideoElement | null): boolean {
    return Boolean(video && this.attachedVideo === video && this.isAttached());
  }

  public attach(video: HTMLVideoElement): boolean {
    if (!video) return false;
    if (this.attachedVideo === video && this.isAttached()) {
      void this.resumeIfSuspended();
      return true;
    }

    const Ctor = getAudioContextConstructor();
    if (!Ctor) return false;

    try {
      if (!this.audioCtx) {
        this.audioCtx = new Ctor();
      }

      if (this.sourceNode && this.attachedVideo !== video) {
        try {
          this.sourceNode.disconnect();
        } catch {
          // ignore
        }
        this.sourceNode = null;
      }

      if (!this.sourceNode) {
        this.sourceNode = this.audioCtx.createMediaElementSource(video);
        this.attachedVideo = video;
      }

      if (this.eqFilters.length !== EQ_BAND_META.length) {
        this.eqFilters = EQ_BAND_META.map((meta) => {
          const filter = this.audioCtx!.createBiquadFilter();
          filter.type = meta.type;
          filter.frequency.value = meta.frequency;
          if (meta.type === 'peaking') {
            filter.Q.value = 1.05;
          }
          filter.gain.value = 0;
          return filter;
        });
      }

      if (!this.gainNode) {
        this.gainNode = this.audioCtx.createGain();
        this.gainNode.gain.value = 1;
      }

      if (!this.compressorNode) {
        this.compressorNode = this.audioCtx.createDynamicsCompressor();
        this.compressorNode.threshold.value = -14;
        this.compressorNode.knee.value = 18;
        this.compressorNode.ratio.value = 4;
        this.compressorNode.attack.value = 0.004;
        this.compressorNode.release.value = 0.18;
      }

      this.rebuildChain(this.lastApplied.compressorEnabled);
      this.applySettings(this.lastApplied);
      void this.resumeIfSuspended();
      return true;
    } catch {
      return false;
    }
  }

  private rebuildChain(useCompressor: boolean): void {
    if (!this.audioCtx || !this.sourceNode || !this.gainNode || !this.compressorNode) return;
    try {
      this.sourceNode.disconnect();
    } catch {
      // ignore
    }
    for (const f of this.eqFilters) {
      try {
        f.disconnect();
      } catch {
        // ignore
      }
    }
    try {
      this.gainNode.disconnect();
    } catch {
      // ignore
    }
    try {
      this.compressorNode.disconnect();
    } catch {
      // ignore
    }

    try {
      let current: AudioNode = this.sourceNode;
      for (const filter of this.eqFilters) {
        current.connect(filter);
        current = filter;
      }
      current.connect(this.gainNode);

      if (useCompressor) {
        this.gainNode.connect(this.compressorNode);
        this.compressorNode.connect(this.audioCtx.destination);
        this.compressorBypassed = false;
      } else {
        this.gainNode.connect(this.audioCtx.destination);
        this.compressorBypassed = true;
      }
    } catch {
      // ignore graph reconnect errors
    }
  }

  public async resumeIfSuspended(): Promise<void> {
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      try {
        await this.audioCtx.resume();
      } catch {
        // wait for next user gesture
      }
    }
  }

  public applySettings(settings: AudioBoostSettings): void {
    this.lastApplied = { ...settings };
    if (!this.audioCtx || !this.gainNode || this.audioCtx.state === 'closed') return;

    const now = this.audioCtx.currentTime;
    const clampedVol = Math.max(0, Math.min(200, settings.volumePercent));

    // Above 100%: video.volume stays 1.0 and GainNode amplifies smoothly from 1.0 up to 2.0 (+6dB)
    const targetGain = clampedVol <= 100 ? 1 : 1 + (clampedVol - 100) / 100;
    try {
      this.gainNode.gain.setTargetAtTime(targetGain, now, 0.02);
    } catch {
      try {
        this.gainNode.gain.value = targetGain;
      } catch {
        // ignore
      }
    }

    this.eqFilters.forEach((filter, idx) => {
      const db = Math.max(-12, Math.min(12, Number(settings.bands[idx] || 0)));
      try {
        filter.gain.setTargetAtTime(db, now, 0.02);
      } catch {
        try {
          filter.gain.value = db;
        } catch {
          // ignore
        }
      }
    });

    if (this.compressorBypassed === settings.compressorEnabled) {
      this.rebuildChain(settings.compressorEnabled);
    }
  }

  public destroy(): void {
    const sourceNode = this.sourceNode;
    const eqFilters = this.eqFilters;
    const gainNode = this.gainNode;
    const compressorNode = this.compressorNode;
    const audioCtx = this.audioCtx;

    // Reset all references immediately so destroy() is 100% idempotent even if re-entered
    this.sourceNode = null;
    this.attachedVideo = null;
    this.eqFilters = [];
    this.gainNode = null;
    this.compressorNode = null;
    this.audioCtx = null;

    try {
      sourceNode?.disconnect();
    } catch {
      // ignore
    }
    for (const f of eqFilters) {
      try {
        f.disconnect();
      } catch {
        // ignore
      }
    }
    try {
      gainNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      compressorNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      if (audioCtx && audioCtx.state !== 'closed') {
        void audioCtx.close().catch(() => {});
      }
    } catch {
      // ignore
    }
  }
}
