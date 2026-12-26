export type VoiceGuidePhase = 'idle' | 'counting' | 'failed' | 'ready';

export const EARLY_RETURN_RESET_VOICE_HI =
  'आपका नहीं हुआ, रीसेट हो गया है, फिर से करो। समझ गए होंगे।';

export const EARLY_RETURN_RESET_MESSAGE_HINGLISH =
  'Aapka nahi hua, reset ho gaya hai, fir se karo. Samajh gaye honge.';

interface AniVoraNativeTtsWindow extends Window {
  AniVoraNative?: {
    requestNotificationPermission?: () => boolean;
    speakHindi?: (text: string) => boolean;
    stopHindiSpeech?: () => void;
  };
}

export interface VoiceGuideCallbacks {
  onStart?: () => void;
  onEnd?: () => void;
  onBlockedOrError?: (blockedByAutoplay: boolean) => void;
}

export function isHindiSpeechSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const nativeBridge = (window as AniVoraNativeTtsWindow).AniVoraNative;
  if (typeof nativeBridge?.speakHindi === 'function') {
    return true;
  }
  return (
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

export function getHindiVerificationScript(
  phase: VoiceGuidePhase,
  countdownSeconds: number
): string {
  const sec = Math.max(3, Math.min(300, Math.round(countdownSeconds || 20)));

  if (phase === 'ready') {
    return 'वेरिफिकेशन पूरा हो गया है। अब नीचे अनलॉक बटन पर टैप करके ऐप शुरू करें।';
  }

  if (phase === 'failed') {
    return EARLY_RETURN_RESET_VOICE_HI;
  }

  return `यह ऐप को फ्री रखने में मदद करता है। स्पॉन्सर लिंक पर टैप करके ${sec} सेकंड इंतज़ार करें, फिर वापस आकर ऐप अनलॉक करें।`;
}

function pickBestHindiVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | null {
  try {
    const voices = synth.getVoices();
    if (!voices || voices.length === 0) return null;

    const hiInVoices = voices.filter((v) =>
      v.lang.toLowerCase().replace('_', '-').startsWith('hi-in')
    );
    const hiVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('hi'));
    const pool = hiInVoices.length > 0 ? hiInVoices : hiVoices;

    if (pool.length > 0) {
      const preferred = pool.find((v) =>
        /google|swara|lekha|madhur|kalpana|hemant|natural|neural/i.test(v.name)
      );
      return preferred || pool[0];
    }

    // Secondary fallback to Indian English voice if device only has en-IN installed
    const enIn = voices.find((v) =>
      v.lang.toLowerCase().replace('_', '-').startsWith('en-in')
    );
    return enIn || null;
  } catch {
    return null;
  }
}

export class HindiVoiceGuidePlayer {
  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private startWatchdog: ReturnType<typeof setTimeout> | null = null;
  private endWatchdog: ReturnType<typeof setTimeout> | null = null;
  private isDisposed = false;

  private clearTimers(): void {
    if (this.startWatchdog) {
      clearTimeout(this.startWatchdog);
      this.startWatchdog = null;
    }
    if (this.endWatchdog) {
      clearTimeout(this.endWatchdog);
      this.endWatchdog = null;
    }
  }

  public stop(): void {
    this.clearTimers();
    this.activeUtterance = null;
    try {
      (window as AniVoraNativeTtsWindow).AniVoraNative?.stopHindiSpeech?.();
    } catch {
      // ignore native bridge error
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore synthesis cancel errors
      }
    }
  }

  public speak(
    text: string,
    callbacks: VoiceGuideCallbacks = {},
    options: { isAutoAttempt?: boolean } = {}
  ): boolean {
    if (this.isDisposed || !isHindiSpeechSupported() || !text.trim()) {
      callbacks.onBlockedOrError?.(false);
      return false;
    }

    // Try native Android TextToSpeech first when running inside the APK
    try {
      const nativeBridge = (window as AniVoraNativeTtsWindow).AniVoraNative;
      if (typeof nativeBridge?.speakHindi === 'function') {
        const spokeNatively = nativeBridge.speakHindi(text);
        if (spokeNatively) {
          this.clearTimers();
          callbacks.onStart?.();
          this.endWatchdog = setTimeout(() => {
            callbacks.onEnd?.();
          }, 4800);
          return true;
        }
      }
    } catch {
      // Fall through to Web Speech API
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      callbacks.onBlockedOrError?.(false);
      return false;
    }

    const synth = window.speechSynthesis;

    try {
      this.clearTimers();
      synth.cancel();

      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'hi-IN';
      utterance.rate = 0.96;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;

      const selectedVoice = pickBestHindiVoice(synth);
      if (selectedVoice) {
        utterance.voice = selectedVoice;
      }

      let hasStarted = false;
      let hasSettled = false;

      const finish = (cb?: () => void) => {
        if (hasSettled) return;
        hasSettled = true;
        this.clearTimers();
        if (this.activeUtterance === utterance) {
          this.activeUtterance = null;
        }
        cb?.();
      };

      utterance.onstart = () => {
        if (this.isDisposed || this.activeUtterance !== utterance) return;
        hasStarted = true;
        if (this.startWatchdog) {
          clearTimeout(this.startWatchdog);
          this.startWatchdog = null;
        }
        // Resume in case Chromium paused synthesis queue internally
        try {
          if (synth.paused) synth.resume();
        } catch {
          // ignore
        }
        callbacks.onStart?.();
      };

      utterance.onend = () => {
        finish(callbacks.onEnd);
      };

      utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
        const errCode = (event?.error || '').toLowerCase();
        // 'canceled' / 'interrupted' happens normally when user clicks Stop or replays
        if (errCode === 'canceled' || errCode === 'interrupted') {
          finish(callbacks.onEnd);
          return;
        }
        const blocked = errCode === 'not-allowed' || Boolean(options.isAutoAttempt && !hasStarted);
        finish(() => callbacks.onBlockedOrError?.(blocked));
      };

      this.activeUtterance = utterance;
      synth.speak(utterance);

      // Watchdog if browser silently blocks auto-speech without firing onerror
      this.startWatchdog = setTimeout(() => {
        if (!hasStarted && !hasSettled && this.activeUtterance === utterance) {
          if (synth.speaking && !synth.paused) {
            hasStarted = true;
            callbacks.onStart?.();
            return;
          }
          try {
            synth.cancel();
          } catch {
            // ignore
          }
          finish(() => callbacks.onBlockedOrError?.(Boolean(options.isAutoAttempt)));
        }
      }, options.isAutoAttempt ? 700 : 1200);

      // Hard safety ceiling so UI never stays stuck in speaking state (max 24s)
      this.endWatchdog = setTimeout(() => {
        finish(callbacks.onEnd);
      }, 24000);

      return true;
    } catch {
      this.clearTimers();
      callbacks.onBlockedOrError?.(Boolean(options.isAutoAttempt));
      return false;
    }
  }

  public dispose(): void {
    this.isDisposed = true;
    this.stop();
  }
}
