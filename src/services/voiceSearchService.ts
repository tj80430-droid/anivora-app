export type VoiceSearchLang = 'en-IN' | 'hi-IN';

export type VoiceSearchErrorCode =
  | 'not-allowed'
  | 'no-speech'
  | 'audio-capture'
  | 'network'
  | 'unsupported'
  | 'unknown';

export interface VoiceSearchCallbacks {
  onListeningChange: (listening: boolean) => void;
  onInterimTranscript: (exactTranscript: string) => void;
  onFinalTranscript: (exactTranscript: string) => void;
  onError: (code: VoiceSearchErrorCode, message: string) => void;
  onEnd?: () => void;
}

interface SpeechRecognitionAlternativeLike {
  transcript?: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex?: number;
  results?: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onspeechstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface AniVoraNativeVoiceBridge {
  isNativeVoiceSupported?: () => boolean;
  startVoiceRecognition?: (langTag: string) => boolean;
  stopVoiceRecognition?: () => void;
}

interface NativeVoiceEventDetail {
  type?: 'permission_request' | 'start' | 'speech_start' | 'partial' | 'final' | 'error' | 'end';
  sessionId?: number;
  text?: string;
  code?: string;
}

type VoiceWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionInstanceLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionInstanceLike;
  AniVoraNative?: AniVoraNativeVoiceBridge;
};

const START_WATCHDOG_MS = 5000;
const LISTENING_WATCHDOG_MS = 12000;
const PERMISSION_WATCHDOG_MS = 30000;

export function normalizeExactSpokenTranscript(rawText: string): string {
  if (!rawText) return '';
  return rawText
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.?!।]+$/g, '')
    .trim();
}

function appendDeduplicatedSegment(segments: string[], rawPart: string): void {
  const part = normalizeExactSpokenTranscript(rawPart);
  if (!part) return;
  if (segments.length === 0) {
    segments.push(part);
    return;
  }
  const prev = segments[segments.length - 1];
  const prevLower = prev.toLowerCase();
  const partLower = part.toLowerCase();

  // Exact duplicate repeated by mobile Chromium STT
  if (partLower === prevLower) {
    return;
  }
  // Cumulative progressive transcript (e.g. "pushpa" -> "pushpa 2"): replace previous
  if (partLower.startsWith(`${prevLower} `)) {
    segments[segments.length - 1] = part;
    return;
  }
  // Shorter stale overlap of already-captured segment
  if (prevLower.startsWith(`${partLower} `)) {
    return;
  }
  segments.push(part);
}

function extractWebSpeechTranscript(results?: ArrayLike<SpeechRecognitionResultLike>): {
  text: string;
  isFinal: boolean;
} {
  if (!results || results.length === 0) {
    return { text: '', isFinal: false };
  }

  const finalSegments: string[] = [];
  const interimSegments: string[] = [];
  let hasFinal = false;

  for (let i = 0; i < results.length; i += 1) {
    const res = results[i];
    const transcript = String(res?.[0]?.transcript || '');
    if (!transcript.trim()) continue;
    if (res?.isFinal) {
      hasFinal = true;
      appendDeduplicatedSegment(finalSegments, transcript);
    } else {
      appendDeduplicatedSegment(interimSegments, transcript);
    }
  }

  const merged: string[] = [...finalSegments];
  for (const interim of interimSegments) {
    appendDeduplicatedSegment(merged, interim);
  }

  return {
    text: normalizeExactSpokenTranscript(merged.join(' ')),
    isFinal: hasFinal && interimSegments.length === 0,
  };
}

function mapVoiceErrorMessage(rawCode: string): { code: VoiceSearchErrorCode; message: string } {
  const normalized = String(rawCode || '').trim().toLowerCase();
  if (normalized === 'not-allowed' || normalized === 'service-not-allowed') {
    return {
      code: 'not-allowed',
      message: 'Microphone permission denied. Allow mic access and tap again.',
    };
  }
  if (normalized === 'no-speech' || normalized === 'nomatch') {
    return {
      code: 'no-speech',
      message: 'No speech heard. Tap the mic and speak clearly.',
    };
  }
  if (normalized === 'audio-capture') {
    return {
      code: 'audio-capture',
      message: 'Microphone unavailable on this device.',
    };
  }
  if (normalized === 'network') {
    return {
      code: 'network',
      message: 'Voice search needs an internet connection. Please try again.',
    };
  }
  if (normalized === 'unsupported') {
    return {
      code: 'unsupported',
      message: 'Voice input is not supported on this device. Please type to search.',
    };
  }
  return {
    code: 'unknown',
    message: 'Could not capture voice input. Tap the mic to try again.',
  };
}

export function isVoiceSearchSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as VoiceWindow;
  if (typeof win.AniVoraNative?.startVoiceRecognition === 'function') {
    if (typeof win.AniVoraNative.isNativeVoiceSupported === 'function') {
      try {
        if (win.AniVoraNative.isNativeVoiceSupported()) return true;
      } catch {
        // fall through to Web Speech check
      }
    } else {
      return true;
    }
  }
  return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
}

export class VoiceSearchController {
  private callbacks: VoiceSearchCallbacks;
  private webRecognition: SpeechRecognitionInstanceLike | null = null;
  private nativeEventListener: ((event: Event) => void) | null = null;
  private lifecycleCleanup: (() => void) | null = null;
  private watchdogTimer: number | null = null;
  private listening = false;
  private activeEngine: 'native' | 'web' | null = null;
  private sessionSeq = 0;
  private activeNativeSessionId: number | null = null;
  private lastTranscript = '';
  private committedFinal = false;
  private disposed = false;

  constructor(callbacks: VoiceSearchCallbacks) {
    this.callbacks = callbacks;
  }

  public updateCallbacks(callbacks: VoiceSearchCallbacks): void {
    this.callbacks = callbacks;
  }

  public isListening(): boolean {
    return this.listening;
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      window.clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private armWatchdog(ms: number, sessionId: number, onTimeoutCode: VoiceSearchErrorCode): void {
    this.clearWatchdog();
    this.watchdogTimer = window.setTimeout(() => {
      if (this.disposed || sessionId !== this.sessionSeq) return;
      const captured = this.lastTranscript;
      this.cleanupSession(true);
      if (captured && !this.committedFinal) {
        this.committedFinal = true;
        this.callbacks.onFinalTranscript(captured);
        this.callbacks.onEnd?.();
        return;
      }
      const mapped = mapVoiceErrorMessage(onTimeoutCode);
      this.callbacks.onError(mapped.code, mapped.message);
      this.callbacks.onEnd?.();
    }, ms);
  }

  private removeLifecycleListeners(): void {
    if (this.lifecycleCleanup) {
      this.lifecycleCleanup();
      this.lifecycleCleanup = null;
    }
  }

  private attachLifecycleListeners(engine: 'native' | 'web', sessionId: number): void {
    this.removeLifecycleListeners();
    if (typeof window === 'undefined') return;

    const handleAbortNavigation = () => {
      if (sessionId === this.sessionSeq && this.listening) {
        this.stop();
      }
    };

    const handleVisibilityChange = () => {
      // Only stop web recognition on tab hide; Android native handles lifecycle in MainActivity.onPause
      if (engine === 'web' && document.hidden && sessionId === this.sessionSeq && this.listening) {
        this.stop();
      }
    };

    window.addEventListener('pagehide', handleAbortNavigation);
    window.addEventListener('popstate', handleAbortNavigation);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    this.lifecycleCleanup = () => {
      window.removeEventListener('pagehide', handleAbortNavigation);
      window.removeEventListener('popstate', handleAbortNavigation);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }

  private detachNativeListener(): void {
    if (this.nativeEventListener && typeof window !== 'undefined') {
      window.removeEventListener('anivora-native-voice-event', this.nativeEventListener);
      this.nativeEventListener = null;
    }
  }

  private destroyWebRecognition(): void {
    const rec = this.webRecognition;
    if (!rec) return;
    this.webRecognition = null;
    try {
      rec.onstart = null;
      rec.onspeechstart = null;
      rec.onend = null;
      rec.onerror = null;
      rec.onresult = null;
      rec.abort();
    } catch {
      // ignore teardown errors
    }
  }

  private cleanupSession(stopNativeBridge: boolean): void {
    this.clearWatchdog();
    this.removeLifecycleListeners();
    this.detachNativeListener();
    this.destroyWebRecognition();

    if (stopNativeBridge && this.activeEngine === 'native' && typeof window !== 'undefined') {
      try {
        (window as VoiceWindow).AniVoraNative?.stopVoiceRecognition?.();
      } catch {
        // ignore bridge teardown errors
      }
    }

    this.activeEngine = null;
    this.activeNativeSessionId = null;

    if (this.listening) {
      this.listening = false;
      if (!this.disposed) {
        this.callbacks.onListeningChange(false);
      }
    }
  }

  public stop(): void {
    this.sessionSeq += 1;
    const wasListening = this.listening;
    this.lastTranscript = '';
    this.committedFinal = false;
    this.cleanupSession(true);
    if (wasListening && !this.disposed) {
      this.callbacks.onEnd?.();
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.sessionSeq += 1;
    this.cleanupSession(true);
  }

  public start(lang: VoiceSearchLang): boolean {
    if (this.disposed || typeof window === 'undefined') return false;

    // Tear down any previous session cleanly before starting a fresh one
    this.sessionSeq += 1;
    const sessionId = this.sessionSeq;
    this.cleanupSession(true);
    this.lastTranscript = '';
    this.committedFinal = false;

    const win = window as VoiceWindow;
    const hasNativeBridge = typeof win.AniVoraNative?.startVoiceRecognition === 'function';

    if (hasNativeBridge) {
      let nativeAvailable = true;
      if (typeof win.AniVoraNative?.isNativeVoiceSupported === 'function') {
        try {
          nativeAvailable = Boolean(win.AniVoraNative.isNativeVoiceSupported());
        } catch {
          nativeAvailable = true;
        }
      }
      if (nativeAvailable) {
        const startedNative = this.startNativeEngine(lang, sessionId);
        if (startedNative) return true;
      }
    }

    const SpeechRecognitionCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (SpeechRecognitionCtor) {
      return this.startWebSpeechEngine(SpeechRecognitionCtor, lang, sessionId);
    }

    const unsupported = mapVoiceErrorMessage('unsupported');
    this.callbacks.onError(unsupported.code, unsupported.message);
    return false;
  }

  private startNativeEngine(lang: VoiceSearchLang, sessionId: number): boolean {
    const win = window as VoiceWindow;
    this.activeEngine = 'native';
    this.activeNativeSessionId = null;
    this.listening = true;
    this.callbacks.onListeningChange(true);
    this.attachLifecycleListeners('native', sessionId);
    this.armWatchdog(LISTENING_WATCHDOG_MS, sessionId, 'no-speech');

    const handleNativeEvent = (rawEvent: Event) => {
      if (this.disposed || sessionId !== this.sessionSeq) return;
      const detail = (rawEvent as CustomEvent<NativeVoiceEventDetail>).detail;
      if (!detail || !detail.type) return;

      // Track the native session ID once assigned so stale native callbacks cannot leak
      if (typeof detail.sessionId === 'number') {
        if (this.activeNativeSessionId === null) {
          this.activeNativeSessionId = detail.sessionId;
        } else if (detail.sessionId < this.activeNativeSessionId) {
          return;
        } else if (detail.sessionId > this.activeNativeSessionId) {
          // Updated session ID (e.g., right after permission dialog granted)
          this.activeNativeSessionId = detail.sessionId;
        }
      }

      switch (detail.type) {
        case 'permission_request':
          this.armWatchdog(PERMISSION_WATCHDOG_MS, sessionId, 'not-allowed');
          break;
        case 'start':
          this.listening = true;
          this.callbacks.onListeningChange(true);
          this.armWatchdog(LISTENING_WATCHDOG_MS, sessionId, 'no-speech');
          break;
        case 'speech_start':
          this.armWatchdog(LISTENING_WATCHDOG_MS, sessionId, 'no-speech');
          break;
        case 'partial': {
          const clean = normalizeExactSpokenTranscript(String(detail.text || ''));
          if (!clean) return;
          this.lastTranscript = clean;
          this.armWatchdog(LISTENING_WATCHDOG_MS, sessionId, 'no-speech');
          this.callbacks.onInterimTranscript(clean);
          break;
        }
        case 'final': {
          const clean = normalizeExactSpokenTranscript(String(detail.text || ''));
          this.cleanupSession(false);
          if (clean) {
            this.lastTranscript = clean;
            this.committedFinal = true;
            this.callbacks.onFinalTranscript(clean);
          }
          this.callbacks.onEnd?.();
          break;
        }
        case 'error': {
          const fallbackSpoken = this.lastTranscript;
          const code = String(detail.code || 'unknown');
          this.cleanupSession(false);
          if (code === 'no-speech' && fallbackSpoken && !this.committedFinal) {
            this.committedFinal = true;
            this.callbacks.onFinalTranscript(fallbackSpoken);
            this.callbacks.onEnd?.();
            return;
          }
          const mapped = mapVoiceErrorMessage(code);
          this.callbacks.onError(mapped.code, mapped.message);
          this.callbacks.onEnd?.();
          break;
        }
        case 'end': {
          const fallbackSpoken = this.lastTranscript;
          this.cleanupSession(false);
          if (fallbackSpoken && !this.committedFinal) {
            this.committedFinal = true;
            this.callbacks.onFinalTranscript(fallbackSpoken);
          }
          this.callbacks.onEnd?.();
          break;
        }
      }
    };

    this.nativeEventListener = handleNativeEvent;
    window.addEventListener('anivora-native-voice-event', handleNativeEvent);

    try {
      const started = win.AniVoraNative?.startVoiceRecognition?.(lang);
      if (started === false) {
        this.cleanupSession(false);
        const mapped = mapVoiceErrorMessage('unsupported');
        this.callbacks.onError(mapped.code, mapped.message);
        return false;
      }
      return true;
    } catch {
      this.cleanupSession(false);
      const mapped = mapVoiceErrorMessage('unknown');
      this.callbacks.onError(mapped.code, mapped.message);
      return false;
    }
  }

  private startWebSpeechEngine(
    SpeechRecognitionCtor: new () => SpeechRecognitionInstanceLike,
    lang: VoiceSearchLang,
    sessionId: number
  ): boolean {
    try {
      const recognition = new SpeechRecognitionCtor();
      recognition.lang = lang;
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;

      this.webRecognition = recognition;
      this.activeEngine = 'web';
      this.listening = true;
      this.callbacks.onListeningChange(true);
      this.attachLifecycleListeners('web', sessionId);
      this.armWatchdog(START_WATCHDOG_MS, sessionId, 'no-speech');

      recognition.onstart = () => {
        if (this.disposed || sessionId !== this.sessionSeq) return;
        this.listening = true;
        this.callbacks.onListeningChange(true);
        this.armWatchdog(LISTENING_WATCHDOG_MS, sessionId, 'no-speech');
      };

      recognition.onspeechstart = () => {
        if (this.disposed || sessionId !== this.sessionSeq) return;
        this.armWatchdog(LISTENING_WATCHDOG_MS, sessionId, 'no-speech');
      };

      recognition.onresult = (event) => {
        if (this.disposed || sessionId !== this.sessionSeq) return;
        const { text, isFinal } = extractWebSpeechTranscript(event?.results);
        if (!text) return;

        this.lastTranscript = text;
        this.armWatchdog(LISTENING_WATCHDOG_MS, sessionId, 'no-speech');
        this.callbacks.onInterimTranscript(text);

        if (isFinal) {
          this.committedFinal = true;
          this.cleanupSession(false);
          this.callbacks.onFinalTranscript(text);
          this.callbacks.onEnd?.();
        }
      };

      recognition.onerror = (errEvent) => {
        if (this.disposed || sessionId !== this.sessionSeq) return;
        const rawCode = String(errEvent?.error || 'unknown').toLowerCase();
        const fallbackSpoken = this.lastTranscript;
        this.cleanupSession(false);

        if (rawCode === 'aborted') {
          this.callbacks.onEnd?.();
          return;
        }
        if (rawCode === 'no-speech' && fallbackSpoken && !this.committedFinal) {
          this.committedFinal = true;
          this.callbacks.onFinalTranscript(fallbackSpoken);
          this.callbacks.onEnd?.();
          return;
        }
        const mapped = mapVoiceErrorMessage(rawCode);
        this.callbacks.onError(mapped.code, mapped.message);
        this.callbacks.onEnd?.();
      };

      recognition.onend = () => {
        if (this.disposed || sessionId !== this.sessionSeq) return;
        const fallbackSpoken = this.lastTranscript;
        this.cleanupSession(false);
        if (fallbackSpoken && !this.committedFinal) {
          this.committedFinal = true;
          this.callbacks.onFinalTranscript(fallbackSpoken);
        }
        this.callbacks.onEnd?.();
      };

      recognition.start();
      return true;
    } catch {
      this.cleanupSession(false);
      const mapped = mapVoiceErrorMessage('unknown');
      this.callbacks.onError(mapped.code, mapped.message);
      return false;
    }
  }
}
