import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Globe } from 'lucide-react';
import { SmoothSpinner } from '../components/SmoothSpinner';
import translations from './translations.json';
import {
  PLAYBACK_PREFS_CHANGED_EVENT,
  STORAGE_KEY_CAPTIONS_ENABLED,
  STORAGE_KEY_PREF_AUDIO,
  STORAGE_KEY_PREF_SUBTITLE,
  savePlaybackPreferences,
} from '../services/playbackPreferences';

export type AppLanguageCode = 'en' | 'hi' | 'ja' | 'hi-Latn' | 'es' | 'ko' | 'ta';

export interface LanguageOption {
  code: AppLanguageCode;
  englishName: string;
  nativeName: string;
  shortBadge: string;
  flag: string;
}

export const SUPPORTED_LANGUAGES: LanguageOption[] = [
  { code: 'en', englishName: 'English', nativeName: 'English', shortBadge: 'EN', flag: '🇺🇸' },
  { code: 'hi', englishName: 'Hindi', nativeName: 'हिन्दी', shortBadge: 'HI', flag: '🇮🇳' },
  { code: 'ja', englishName: 'Japanese', nativeName: '日本語', shortBadge: 'JA', flag: '🇯🇵' },
  { code: 'hi-Latn', englishName: 'Hinglish', nativeName: 'Hinglish', shortBadge: 'HN', flag: '✨' },
  { code: 'es', englishName: 'Spanish', nativeName: 'Español', shortBadge: 'ES', flag: '🇪🇸' },
  { code: 'ko', englishName: 'Korean', nativeName: '한국어', shortBadge: 'KO', flag: '🇰🇷' },
  { code: 'ta', englishName: 'Tamil', nativeName: 'தமிழ்', shortBadge: 'TA', flag: '🇮🇳' },
];

export type PreferredAudioTrack = 'Hindi Dub' | 'Japanese' | 'English Dub';
export type PreferredSubtitleMode = 'English Sub' | 'Hindi Sub' | 'Off';

export const UI_LANGUAGE_STORAGE_KEY = 'anivora_ui_language_v1';
export const DEFAULT_AUDIO_STORAGE_KEY = 'anivora_default_audio_v1';
export const DEFAULT_SUBS_STORAGE_KEY = 'anivora_default_subs_v1';
export const AUTOPLAY_NEXT_STORAGE_KEY = 'anivora_autoplay_next_v1';

type TranslationDict = Record<string, any>;

const DICTIONARIES: Record<AppLanguageCode, TranslationDict> = {
  en: translations.en,
  hi: translations.hi,
  ja: translations.ja,
  'hi-Latn': translations['hi-Latn'],
  es: translations.es,
  ko: translations.ko,
  ta: translations.ta,
};

function isSupportedLanguage(val: unknown): val is AppLanguageCode {
  return (
    val === 'en' ||
    val === 'hi' ||
    val === 'ja' ||
    val === 'hi-Latn' ||
    val === 'es' ||
    val === 'ko' ||
    val === 'ta'
  );
}

function loadSavedLanguage(): AppLanguageCode {
  if (typeof window === 'undefined') return 'en';
  try {
    const saved = localStorage.getItem(UI_LANGUAGE_STORAGE_KEY);
    if (isSupportedLanguage(saved)) return saved;
  } catch {
    // ignore storage read error
  }
  return 'en';
}

function loadSavedAudio(): PreferredAudioTrack {
  if (typeof window === 'undefined') return 'Hindi Dub';
  try {
    const prefCode = (localStorage.getItem(STORAGE_KEY_PREF_AUDIO) || '').toLowerCase().trim();
    if (prefCode === 'hi') return 'Hindi Dub';
    if (prefCode === 'en') return 'English Dub';
    if (prefCode === 'ja') return 'Japanese';
    const saved = localStorage.getItem(DEFAULT_AUDIO_STORAGE_KEY);
    if (saved === 'Hindi Dub' || saved === 'Japanese' || saved === 'English Dub') {
      return saved;
    }
  } catch {
    // ignore
  }
  return 'Hindi Dub';
}

function loadSavedSubtitles(): PreferredSubtitleMode {
  if (typeof window === 'undefined') return 'Off';
  try {
    const captionsOn = localStorage.getItem(STORAGE_KEY_CAPTIONS_ENABLED);
    if (captionsOn === 'false') return 'Off';
    const subCode = (localStorage.getItem(STORAGE_KEY_PREF_SUBTITLE) || '').toLowerCase().trim();
    if (subCode === 'hi' && captionsOn === 'true') return 'Hindi Sub';
    if (subCode === 'en' && captionsOn === 'true') return 'English Sub';
    const saved = localStorage.getItem(DEFAULT_SUBS_STORAGE_KEY);
    if (saved === 'English Sub' || saved === 'Hindi Sub' || saved === 'Off') {
      return saved;
    }
  } catch {
    // ignore
  }
  return 'Off';
}

function loadSavedAutoPlayNext(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const saved = localStorage.getItem(AUTOPLAY_NEXT_STORAGE_KEY);
    if (saved === 'false') return false;
  } catch {
    // ignore
  }
  return true;
}

function resolveNestedKey(dict: TranslationDict | undefined, path: string): string | undefined {
  if (!dict) return undefined;
  const parts = path.split('.');
  let current: any = dict;
  for (const part of parts) {
    if (current && typeof current === 'object' && part in current) {
      current = current[part];
    } else {
      return undefined;
    }
  }
  return typeof current === 'string' ? current : undefined;
}

function interpolateVars(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_match, key) =>
    vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : `{${key}}`
  );
}

export interface I18nContextValue {
  language: AppLanguageCode;
  languageMeta: LanguageOption;
  setLanguage: (lang: AppLanguageCode, options?: { showLoader?: boolean }) => void;
  isSwitchingLanguage: boolean;
  preferredAudio: PreferredAudioTrack;
  setPreferredAudio: (audio: PreferredAudioTrack) => void;
  preferredSubtitles: PreferredSubtitleMode;
  setPreferredSubtitles: (subs: PreferredSubtitleMode) => void;
  autoPlayNext: boolean;
  setAutoPlayNext: (enabled: boolean) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
}

const GLOBAL_CTX_KEY = '__ANIVORA_I18N_CONTEXT_V1__';

function getSingletonI18nContext(): React.Context<I18nContextValue | null> {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_CTX_KEY]) {
    g[GLOBAL_CTX_KEY] = createContext<I18nContextValue | null>(null);
  }
  return g[GLOBAL_CTX_KEY] as React.Context<I18nContextValue | null>;
}

const I18nContext = getSingletonI18nContext();

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const existingParentCtx = useContext(I18nContext);
  const [language, setLanguageState] = useState<AppLanguageCode>(() => loadSavedLanguage());
  const [isSwitchingLanguage, setIsSwitchingLanguage] = useState(false);
  const [preferredAudio, setPreferredAudioState] = useState<PreferredAudioTrack>(() => loadSavedAudio());
  const [preferredSubtitles, setPreferredSubtitlesState] = useState<PreferredSubtitleMode>(() =>
    loadSavedSubtitles()
  );
  const [autoPlayNext, setAutoPlayNextState] = useState<boolean>(() => loadSavedAutoPlayNext());
  const switchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = language;
    }
  }, [language]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === UI_LANGUAGE_STORAGE_KEY && isSupportedLanguage(e.newValue)) {
        setLanguageState(e.newValue);
      }
      if (
        e.key === STORAGE_KEY_PREF_AUDIO ||
        e.key === DEFAULT_AUDIO_STORAGE_KEY ||
        e.key === STORAGE_KEY_PREF_SUBTITLE ||
        e.key === DEFAULT_SUBS_STORAGE_KEY ||
        e.key === STORAGE_KEY_CAPTIONS_ENABLED
      ) {
        setPreferredAudioState(loadSavedAudio());
        setPreferredSubtitlesState(loadSavedSubtitles());
      }
    };
    const onPlaybackPrefsChanged = () => {
      setPreferredAudioState(loadSavedAudio());
      setPreferredSubtitlesState(loadSavedSubtitles());
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(PLAYBACK_PREFS_CHANGED_EVENT, onPlaybackPrefsChanged);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(PLAYBACK_PREFS_CHANGED_EVENT, onPlaybackPrefsChanged);
      if (switchTimerRef.current) clearTimeout(switchTimerRef.current);
    };
  }, []);

  const setLanguage = useCallback(
    (nextLang: AppLanguageCode, options?: { showLoader?: boolean }) => {
      if (!isSupportedLanguage(nextLang)) return;
      const shouldShowLoader = options?.showLoader !== false;

      if (switchTimerRef.current) {
        clearTimeout(switchTimerRef.current);
        switchTimerRef.current = null;
      }

      if (shouldShowLoader) {
        setIsSwitchingLanguage(true);
      }

      setLanguageState(nextLang);
      try {
        localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, nextLang);
        document.documentElement.lang = nextLang;
      } catch {
        // ignore storage errors
      }

      if (shouldShowLoader) {
        switchTimerRef.current = setTimeout(() => {
          setIsSwitchingLanguage(false);
          switchTimerRef.current = null;
        }, 420);
      }
    },
    []
  );

  const setPreferredAudio = useCallback((audio: PreferredAudioTrack) => {
    setPreferredAudioState(audio);
    try {
      localStorage.setItem(DEFAULT_AUDIO_STORAGE_KEY, audio);
      const code = audio === 'Hindi Dub' ? 'hi' : audio === 'English Dub' ? 'en' : 'ja';
      savePlaybackPreferences({ audio: code });
    } catch {
      // ignore
    }
  }, []);

  const setPreferredSubtitles = useCallback((subs: PreferredSubtitleMode) => {
    setPreferredSubtitlesState(subs);
    try {
      localStorage.setItem(DEFAULT_SUBS_STORAGE_KEY, subs);
      if (subs === 'Off') {
        savePlaybackPreferences({ captionsEnabled: false });
      } else {
        savePlaybackPreferences({
          subtitle: subs === 'Hindi Sub' ? 'hi' : 'en',
          captionsEnabled: true,
        });
      }
    } catch {
      // ignore
    }
  }, []);

  const setAutoPlayNext = useCallback((enabled: boolean) => {
    setAutoPlayNextState(enabled);
    try {
      localStorage.setItem(AUTOPLAY_NEXT_STORAGE_KEY, enabled ? 'true' : 'false');
    } catch {
      // ignore
    }
  }, []);

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>): string => {
      const activeDict = DICTIONARIES[language] || DICTIONARIES.en;
      const raw =
        resolveNestedKey(activeDict, key) ??
        resolveNestedKey(DICTIONARIES.en, key) ??
        key;
      return interpolateVars(raw, vars);
    },
    [language]
  );

  const languageMeta = useMemo(
    () => SUPPORTED_LANGUAGES.find((l) => l.code === language) || SUPPORTED_LANGUAGES[0],
    [language]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      language,
      languageMeta,
      setLanguage,
      isSwitchingLanguage,
      preferredAudio,
      setPreferredAudio,
      preferredSubtitles,
      setPreferredSubtitles,
      autoPlayNext,
      setAutoPlayNext,
      t,
    }),
    [
      language,
      languageMeta,
      setLanguage,
      isSwitchingLanguage,
      preferredAudio,
      setPreferredAudio,
      preferredSubtitles,
      setPreferredSubtitles,
      autoPlayNext,
      setAutoPlayNext,
      t,
    ]
  );

  if (existingParentCtx) {
    return <>{children}</>;
  }

  return (
    <I18nContext.Provider value={value}>
      {children}
      {isSwitchingLanguage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-[99998] bg-black/85 backdrop-blur-xl flex flex-col items-center justify-center p-6 text-center select-none animate-in fade-in duration-150"
        >
          <div className="relative flex items-center justify-center mb-4">
            <SmoothSpinner size="xl" tone="red" label="Switching language" />
            <div className="absolute w-8 h-8 rounded-full bg-black/90 border border-white/15 flex items-center justify-center">
              <Globe className="w-4 h-4 text-[#E50914]" />
            </div>
          </div>
          <p className="text-sm font-black text-white tracking-tight flex items-center gap-2">
            <span>{languageMeta.flag}</span>
            <span>{languageMeta.nativeName}</span>
          </p>
          <p className="text-xs text-neutral-300 mt-1 flex items-center gap-1.5">
            <SmoothSpinner size="xs" tone="red" label="Loading language" />
            <span>{t('settings.switchingLanguage', { lang: languageMeta.nativeName })}</span>
          </p>
        </div>
      )}
    </I18nContext.Provider>
  );
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (ctx) return ctx;

  // Fallback safe dictionary resolver if rendered outside I18nProvider
  const fallbackLang = loadSavedLanguage();
  const fallbackMeta =
    SUPPORTED_LANGUAGES.find((l) => l.code === fallbackLang) || SUPPORTED_LANGUAGES[0];
  return {
    language: fallbackLang,
    languageMeta: fallbackMeta,
    setLanguage: (nextLang) => {
      if (!isSupportedLanguage(nextLang)) return;
      try {
        localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, nextLang);
        document.documentElement.lang = nextLang;
      } catch {
        // ignore
      }
    },
    isSwitchingLanguage: false,
    preferredAudio: loadSavedAudio(),
    setPreferredAudio: () => {},
    preferredSubtitles: loadSavedSubtitles(),
    setPreferredSubtitles: () => {},
    autoPlayNext: loadSavedAutoPlayNext(),
    setAutoPlayNext: () => {},
    t: (key, vars) => {
      const dict = DICTIONARIES[fallbackLang] || DICTIONARIES.en;
      const raw =
        resolveNestedKey(dict, key) ??
        resolveNestedKey(DICTIONARIES.en, key) ??
        key;
      return interpolateVars(raw, vars);
    },
  };
}
