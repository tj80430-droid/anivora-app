import React, { useState, useRef, useEffect } from 'react';
import {
  Check,
  Globe,
  Headphones,
  PlayCircle,
  Settings,
  Subtitles,
  X,
} from 'lucide-react';
import {
  AppLanguageCode,
  PreferredAudioTrack,
  PreferredSubtitleMode,
  SUPPORTED_LANGUAGES,
  useI18n,
} from '../i18n/I18nContext';

interface SettingsAudioModalProps {
  onClose: () => void;
}

export const SettingsAudioModal: React.FC<SettingsAudioModalProps> = ({ onClose }) => {
  const {
    language,
    setLanguage,
    preferredAudio,
    setPreferredAudio,
    preferredSubtitles,
    setPreferredSubtitles,
    autoPlayNext,
    setAutoPlayNext,
    t,
  } = useI18n();

  const [confirmBanner, setConfirmBanner] = useState<string | null>(null);
  const secretTapCountRef = useRef(0);
  const secretTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (secretTapTimerRef.current) clearTimeout(secretTapTimerRef.current);
    };
  }, []);

  const handleSecretSettingsIconTap = () => {
    secretTapCountRef.current += 1;
    if (secretTapTimerRef.current) clearTimeout(secretTapTimerRef.current);
    if (secretTapCountRef.current >= 7) {
      secretTapCountRef.current = 0;
      onClose();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('anivora-open-hidden-admin'));
      }
      return;
    }
    secretTapTimerRef.current = setTimeout(() => {
      secretTapCountRef.current = 0;
    }, 3000);
  };

  const handleSelectLanguage = (code: AppLanguageCode, nativeName: string) => {
    setLanguage(code, { showLoader: true });
    setConfirmBanner(t('settings.languageApplied', { lang: nativeName }));
  };

  const audioOptions: { value: PreferredAudioTrack; label: string }[] = [
    { value: 'Hindi Dub', label: t('settings.audioHindi') },
    { value: 'Japanese', label: t('settings.audioJapanese') },
    { value: 'English Dub', label: t('settings.audioEnglish') },
  ];

  const subtitleOptions: { value: PreferredSubtitleMode; label: string }[] = [
    { value: 'English Sub', label: t('settings.subsEnglish') },
    { value: 'Hindi Sub', label: t('settings.subsHindi') },
    { value: 'Off', label: t('settings.subsOff') },
  ];

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[210] bg-black/82 flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full md:max-w-md bg-[#121216] border border-white/15 rounded-t-[28px] sm:rounded-3xl max-h-[88dvh] flex flex-col shadow-[0_24px_70px_rgba(0,0,0,0.92)] overflow-hidden"
      >
        <div className="w-10 h-1 rounded-full bg-white/20 mx-auto mt-2.5 sm:hidden shrink-0" />

        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-3 shrink-0 bg-[#15151a]">
          <div className="flex items-center gap-3 min-w-0">
            <div
              onClick={handleSecretSettingsIconTap}
              className="w-10 h-10 rounded-2xl bg-[#E50914]/15 border border-[#E50914]/40 flex items-center justify-center text-[#E50914] shrink-0 touch-manipulation"
            >
              <Settings className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-black text-white truncate">{t('settings.title')}</h2>
              <p className="text-[11px] text-neutral-400 truncate">{t('settings.subtitle')}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="w-9 h-9 rounded-full iphone-glass-icon flex items-center justify-center text-white transition-transform active:scale-90 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))]">
          {confirmBanner && (
            <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-xs font-bold text-emerald-300 flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0 text-emerald-400" />
              <span>{confirmBanner}</span>
            </div>
          )}

          {/* 1. App Language Selector */}
          <section className="space-y-2.5">
            <div className="flex items-start gap-2.5">
              <Globe className="w-4 h-4 text-[#E50914] mt-0.5 shrink-0" />
              <div>
                <h3 className="text-xs font-black uppercase tracking-wider text-white">
                  {t('settings.appLanguageTitle')}
                </h3>
                <p className="text-[11px] text-neutral-400 mt-0.5 leading-snug">
                  {t('settings.appLanguageDesc')}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              {SUPPORTED_LANGUAGES.map((lang) => {
                const isSelected = language === lang.code;
                return (
                  <button
                    key={lang.code}
                    type="button"
                    onClick={() => handleSelectLanguage(lang.code, lang.nativeName)}
                    className={`p-3 rounded-2xl text-left flex items-center justify-between gap-2 cursor-pointer ${
                      isSelected
                        ? 'iphone-glass-btn-red text-white'
                        : 'iphone-glass-btn text-neutral-200'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm leading-none" aria-hidden="true">
                          {lang.flag}
                        </span>
                        <span className="text-xs font-black text-white truncate">
                          {lang.nativeName}
                        </span>
                      </div>
                      <p className="text-[10px] text-neutral-400 mt-0.5 truncate">
                        {lang.englishName} · {lang.shortBadge}
                      </p>
                    </div>
                    {isSelected && (
                      <div className="w-5 h-5 rounded-full bg-[#E50914] flex items-center justify-center shrink-0">
                        <Check className="w-3 h-3 text-white" />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. Audio & Subtitles Preferences */}
          <section className="space-y-3.5 pt-2 border-t border-white/10">
            <div className="flex items-center gap-2">
              <Headphones className="w-4 h-4 text-purple-400 shrink-0" />
              <h3 className="text-xs font-black uppercase tracking-wider text-white">
                {t('settings.audioSubtitlesTitle')}
              </h3>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-neutral-400 block">
                {t('settings.defaultAudioLabel')}
              </label>
              <div className="grid grid-cols-3 gap-2">
                {audioOptions.map((opt) => {
                  const active = preferredAudio === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setPreferredAudio(opt.value)}
                      className={`py-2 px-2 rounded-xl text-[11px] font-bold cursor-pointer truncate ${
                        active
                          ? 'iphone-glass-btn-red text-white'
                          : 'iphone-glass-btn text-neutral-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-neutral-400 flex items-center gap-1.5">
                <Subtitles className="w-3.5 h-3.5 text-neutral-400" />
                <span>{t('settings.defaultSubtitlesLabel')}</span>
              </label>
              <div className="grid grid-cols-3 gap-2">
                {subtitleOptions.map((opt) => {
                  const active = preferredSubtitles === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setPreferredSubtitles(opt.value)}
                      className={`py-2 px-2 rounded-xl text-[11px] font-bold cursor-pointer truncate ${
                        active
                          ? 'iphone-glass-btn-red text-white'
                          : 'iphone-glass-btn text-neutral-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* 3. Playback Behavior */}
          <section className="space-y-2.5 pt-2 border-t border-white/10">
            <div className="flex items-center gap-2">
              <PlayCircle className="w-4 h-4 text-emerald-400 shrink-0" />
              <h3 className="text-xs font-black uppercase tracking-wider text-white">
                {t('settings.playbackPrefsTitle')}
              </h3>
            </div>

            <button
              type="button"
              onClick={() => setAutoPlayNext(!autoPlayNext)}
              className="w-full p-3.5 rounded-2xl iphone-glass-btn flex items-center justify-between gap-3 text-left cursor-pointer"
            >
              <div className="min-w-0">
                <p className="text-xs font-bold text-white">{t('settings.autoPlayNext')}</p>
                <p className="text-[10px] text-neutral-400 mt-0.5">{t('settings.autoPlayNextDesc')}</p>
              </div>
              <div
                className={`w-11 h-6 rounded-full p-0.5 transition shrink-0 ${
                  autoPlayNext ? 'bg-[#E50914]' : 'bg-neutral-700'
                }`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-white shadow transition-transform ${
                    autoPlayNext ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </div>
            </button>
          </section>

          {/* App Version Info */}
          <div className="pt-3 pb-1 text-center select-none">
            <p className="text-[10.5px] font-semibold text-white/45 tracking-wider">
              AniVora v3.6.0 (Build 13)
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
