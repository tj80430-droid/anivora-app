import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Sparkles, X } from 'lucide-react';
import {
  ANIME_CHARACTER_AVATARS,
  CharacterAvatarOption,
  getCharacterAvatarOption,
  getCharacterAvatarUrl,
  inferCharacterAvatarId,
  isDefaultAnivoraAvatarUrl,
  isHighResAnimePortraitUrl,
  resolveAccountCardTheme,
  useCharacterAvatars,
} from '../utils/avatar';
import {
  AniVoraInlineLogoSvg,
  PERMANENT_ANIVORA_LOGO_ASSET,
} from './AniVoraEmblem';

interface CharacterAvatarThumbProps {
  avatarId?: string | null;
  avatarUrl?: string | null;
  alt?: string;
  className?: string;
  hydratedUrls?: Record<string, string>;
}

function normalizeAvatarImgSrc(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.startsWith('//')) return `https:${clean}`;
  return clean.replace(/^http:\/\//i, 'https://');
}

export const CharacterAvatarThumb: React.FC<CharacterAvatarThumbProps> = ({
  avatarId,
  avatarUrl,
  alt = 'Avatar',
  className = 'w-full h-full',
  hydratedUrls,
}) => {
  const resolvedId = inferCharacterAvatarId(avatarId, avatarUrl);
  const option: CharacterAvatarOption | undefined = getCharacterAvatarOption(resolvedId);
  const isDefaultEmblem =
    resolvedId === 'default' || (!resolvedId && isDefaultAnivoraAvatarUrl(avatarUrl));

  const candidates = useMemo(() => {
    if (isDefaultEmblem) return [PERMANENT_ANIVORA_LOGO_ASSET];
    const list: string[] = [];
    const seen = new Set<string>();
    const add = (raw?: string | null) => {
      const normalized = normalizeAvatarImgSrc(raw);
      if (normalized && !isDefaultAnivoraAvatarUrl(normalized) && !seen.has(normalized)) {
        seen.add(normalized);
        list.push(normalized);
      }
    };
    const canonicalHighRes = getCharacterAvatarUrl(resolvedId, hydratedUrls);
    if (isHighResAnimePortraitUrl(canonicalHighRes)) {
      add(canonicalHighRes);
    }
    add(avatarUrl);
    add(option?.fallbackUrl);
    add(hydratedUrls?.[resolvedId]);
    add(canonicalHighRes);
    add(option?.backupUrl);
    return list;
  }, [isDefaultEmblem, avatarUrl, hydratedUrls, resolvedId, option?.fallbackUrl, option?.backupUrl]);

  const candidatesKey = candidates.join('|');
  const [attemptIdx, setAttemptIdx] = useState(0);
  const [defaultLogoFailed, setDefaultLogoFailed] = useState(false);

  useEffect(() => {
    setAttemptIdx(0);
    setDefaultLogoFailed(false);
  }, [candidatesKey]);

  if (isDefaultEmblem) {
    if (defaultLogoFailed) {
      return <AniVoraInlineLogoSvg className={`${className} block object-cover`} />;
    }
    return (
      <img
        src={PERMANENT_ANIVORA_LOGO_ASSET}
        alt={alt}
        decoding="async"
        className={`${className} block object-cover`}
        onError={() => setDefaultLogoFailed(true)}
      />
    );
  }

  const resolvedSrc = candidates[attemptIdx] || '';

  if (!resolvedSrc) {
    const gradient = option?.accentGradient || 'from-purple-600 via-fuchsia-600 to-rose-600';
    const monogram = option?.monogram || alt.slice(0, 2).toUpperCase() || 'AV';
    return (
      <div
        className={`${className} bg-gradient-to-br ${gradient} flex items-center justify-center text-white font-black text-sm tracking-tight select-none`}
      >
        {monogram}
      </div>
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      loading="eager"
      decoding="async"
      referrerPolicy="no-referrer"
      className={`${className} block object-cover object-[50%_18%]`}
      onError={() => setAttemptIdx((prev) => prev + 1)}
    />
  );
};

interface InlineAvatarPickerStripProps {
  selectedAvatarId: string;
  onSelectAvatar: (avatarId: string) => void;
}

export const InlineAvatarPickerStrip: React.FC<InlineAvatarPickerStripProps> = ({
  selectedAvatarId,
  onSelectAvatar,
}) => {
  const hydratedUrls = useCharacterAvatars(true);
  const activeOption =
    selectedAvatarId && selectedAvatarId !== 'auto'
      ? getCharacterAvatarOption(selectedAvatarId)
      : undefined;

  return (
    <div className="relative z-10 login-glass-field rounded-2xl px-3 py-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-white/70 flex items-center gap-1.5">
          <Sparkles className="w-3 h-3 text-[#ff4d6d]" />
          Choose Character Avatar
        </span>
        <span className="text-[10px] font-semibold text-white/60 truncate">
          {activeOption ? activeOption.label : 'Saved / Default'}
        </span>
      </div>

      <div className="flex items-center gap-2.5 overflow-x-auto pb-1 no-scrollbar">
        {ANIME_CHARACTER_AVATARS.map((item) => {
          const isSelected = selectedAvatarId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectAvatar(isSelected ? 'auto' : item.id)}
              title={item.fullName}
              className="flex flex-col items-center gap-1 shrink-0 cursor-pointer touch-manipulation active:scale-95 transition-transform focus:outline-none"
            >
              <div
                className={`relative w-11 h-11 rounded-full overflow-hidden transition-[transform,opacity,box-shadow] duration-150 ${
                  isSelected
                    ? 'ring-2 ring-[#ff2b4e] ring-offset-2 ring-offset-[#16161d] scale-105'
                    : 'ring-1 ring-white/20 opacity-85 hover:opacity-100'
                }`}
              >
                <CharacterAvatarThumb
                  avatarId={item.id}
                  avatarUrl={getCharacterAvatarUrl(item.id, hydratedUrls)}
                  alt={item.label}
                  hydratedUrls={hydratedUrls}
                  className="w-full h-full rounded-full"
                />
                {isSelected && (
                  <span className="absolute bottom-0 right-0 w-4 h-4 rounded-full bg-[#ff2b4e] border border-white flex items-center justify-center">
                    <Check className="w-2.5 h-2.5 text-white" strokeWidth={3} />
                  </span>
                )}
              </div>
              <span
                className={`text-[10px] leading-tight truncate max-w-[46px] ${
                  isSelected ? 'text-white font-bold' : 'text-white/65 font-medium'
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

type SeriesCategoryFilter = 'all' | 'jjk' | 'naruto' | 'slayer' | 'pirates_aot' | 'other';

function matchesSeriesFilter(item: CharacterAvatarOption, filter: SeriesCategoryFilter): boolean {
  if (filter === 'all') return true;
  const s = item.series.toLowerCase();
  if (filter === 'jjk') return s.includes('jujutsu');
  if (filter === 'naruto') return s.includes('naruto');
  if (filter === 'slayer') return s.includes('demon slayer');
  if (filter === 'pirates_aot') return s.includes('one piece') || s.includes('attack on titan');
  return (
    !s.includes('jujutsu') &&
    !s.includes('naruto') &&
    !s.includes('demon slayer') &&
    !s.includes('one piece') &&
    !s.includes('attack on titan')
  );
}

interface ChangeAvatarProfileModalProps {
  isOpen: boolean;
  initialUsername: string;
  initialAvatarId?: string | null;
  initialAvatarUrl?: string | null;
  onClose: () => void;
  onSave: (result: { username: string; avatarId: string; avatarUrl: string }) => void;
}

export const ChangeAvatarProfileModal: React.FC<ChangeAvatarProfileModalProps> = ({
  isOpen,
  initialUsername,
  initialAvatarId,
  initialAvatarUrl,
  onClose,
  onSave,
}) => {
  const hydratedUrls = useCharacterAvatars(isOpen);
  const [displayName, setDisplayName] = useState(initialUsername);
  const [seriesFilter, setSeriesFilter] = useState<SeriesCategoryFilter>('all');
  const [selectedId, setSelectedId] = useState<string>(() => {
    const inferred = inferCharacterAvatarId(initialAvatarId, initialAvatarUrl);
    return inferred || 'default';
  });

  useEffect(() => {
    if (!isOpen) return;
    setDisplayName(initialUsername);
    const inferred = inferCharacterAvatarId(initialAvatarId, initialAvatarUrl);
    setSelectedId(inferred || 'default');
    setSeriesFilter('all');
  }, [isOpen, initialUsername, initialAvatarId, initialAvatarUrl]);

  const selectedOption = useMemo(
    () => getCharacterAvatarOption(selectedId) || getCharacterAvatarOption('default')!,
    [selectedId]
  );

  const previewAvatarUrl = useMemo(
    () => getCharacterAvatarUrl(selectedId, hydratedUrls),
    [selectedId, hydratedUrls]
  );

  const liveCardTheme = useMemo(
    () =>
      resolveAccountCardTheme({
        avatarId: selectedId,
        avatarUrl: previewAvatarUrl,
        seed: displayName || initialUsername,
      }),
    [selectedId, previewAvatarUrl, displayName, initialUsername]
  );

  const visibleCharacters = useMemo(
    () => ANIME_CHARACTER_AVATARS.filter((item) => matchesSeriesFilter(item, seriesFilter)),
    [seriesFilter]
  );

  if (!isOpen) return null;

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = displayName.trim() || initialUsername.trim() || 'Anime Fan';
    const nextUrl = getCharacterAvatarUrl(selectedId, hydratedUrls);
    onSave({
      username: trimmedName,
      avatarId: selectedId || 'default',
      avatarUrl: nextUrl,
    });
  };

  const modalContent = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Change Avatar & Profile"
      onClick={onClose}
      className="fixed inset-0 z-[9999] bg-black/80 flex items-center justify-center p-3.5 pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] sm:p-5 select-none overflow-hidden"
    >
      <form
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
        style={{
          background: 'linear-gradient(165deg, #1b1c24 0%, #101117 100%)',
          boxShadow:
            '0 24px 64px rgba(0, 0, 0, 0.84), inset 0 1px 0 rgba(255, 255, 255, 0.18)',
        }}
        className="ios-modal-enter w-full max-w-[440px] sm:max-w-lg max-h-[calc(100dvh-7.25rem)] sm:max-h-[82dvh] flex flex-col rounded-[26px] border border-white/15 p-4 sm:p-5 gap-3.5 shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="text-[17px] font-bold text-white tracking-tight truncate">
              Change Avatar &amp; Profile
            </h3>
            <p className="text-[11px] text-neutral-400 truncate mt-0.5">
              Card palette updates automatically with your character
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="ios-spring-press min-w-[40px] min-h-[40px] rounded-full bg-white/10 hover:bg-white/18 border border-white/15 flex items-center justify-center text-white/80 hover:text-white cursor-pointer touch-manipulation shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Live Dynamic Card Preview */}
        <div
          className="relative rounded-2xl p-3.5 flex items-center gap-3.5 overflow-hidden shrink-0 transition-all duration-300"
          style={{
            background: liveCardTheme.surfaceGradient,
            border: `1px solid ${liveCardTheme.borderRgba}`,
            boxShadow: `0 10px 26px -10px ${liveCardTheme.shadowRgba}, inset 0 1px 0 rgba(255,255,255,0.18)`,
          }}
        >
          <div
            aria-hidden="true"
            className="absolute -top-8 -left-8 w-36 h-36 rounded-full pointer-events-none"
            style={{ background: liveCardTheme.ambientGlowGradient }}
          />
          <div
            className="relative z-10 w-14 h-14 rounded-full overflow-hidden shrink-0 bg-[#0b0e14]"
            style={{
              border: `2px solid ${liveCardTheme.ringColor}`,
              boxShadow: `0 4px 14px ${liveCardTheme.shadowRgba}`,
            }}
          >
            <CharacterAvatarThumb
              avatarId={selectedId}
              avatarUrl={previewAvatarUrl}
              alt={selectedOption.fullName}
              hydratedUrls={hydratedUrls}
              className="w-full h-full rounded-full"
            />
          </div>
          <div className="relative z-10 min-w-0 flex-1">
            <p className="text-[15px] font-black text-white truncate tracking-tight">
              {displayName.trim() || initialUsername || 'Anime Fan'}
            </p>
            <div className="flex items-center gap-1.5 text-[11px] font-semibold mt-0.5 truncate">
              <span style={{ color: liveCardTheme.accentHex }} className="truncate">
                {selectedOption.fullName}
              </span>
              <span className="text-white/40" aria-hidden="true">
                ·
              </span>
              <span className="text-white/65 truncate">{selectedOption.series}</span>
            </div>
          </div>
        </div>

        {/* Display Name */}
        <div className="space-y-1.5 shrink-0">
          <label
            htmlFor="anivora-profile-display-name"
            className="block text-[11px] font-bold uppercase tracking-[0.08em] text-neutral-400"
          >
            Display Name
          </label>
          <input
            id="anivora-profile-display-name"
            type="text"
            maxLength={40}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Enter display name"
            className="w-full min-h-[44px] rounded-2xl bg-black/45 border border-white/15 focus:border-white/40 px-4 py-2.5 text-[15px] font-semibold text-white placeholder-neutral-500 outline-none transition-colors"
          />
        </div>

        {/* Character Cards Selector */}
        <div className="flex-1 min-h-0 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 shrink-0">
            <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-neutral-400">
              Choose Character Card ({visibleCharacters.length})
            </span>
          </div>

          {/* Lightweight Series Filter Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar shrink-0">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'jjk', label: 'Jujutsu Kaisen' },
                { id: 'naruto', label: 'Naruto' },
                { id: 'slayer', label: 'Demon Slayer' },
                { id: 'pirates_aot', label: 'One Piece & AOT' },
                { id: 'other', label: 'More' },
              ] as const
            ).map((tab) => {
              const active = seriesFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSeriesFilter(tab.id)}
                  className={`min-h-[32px] px-3 py-1 rounded-xl text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    active
                      ? 'bg-white text-black'
                      : 'bg-white/[0.07] text-neutral-300 hover:bg-white/[0.12] hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Crisp High-Res Portrait Card Grid inside dedicated scroll wrapper */}
          <div className="flex-1 min-h-[150px] overflow-y-auto overscroll-contain pr-1 -mr-1">
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5 pb-1">
              {visibleCharacters.map((item) => {
                const isSelected = selectedId === item.id;
                const charImgUrl = getCharacterAvatarUrl(item.id, hydratedUrls);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    aria-pressed={isSelected}
                    className="group relative w-full h-[126px] sm:h-[140px] rounded-2xl overflow-hidden cursor-pointer touch-manipulation text-left transition-transform duration-150 active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-white bg-[#13151d]"
                    style={{
                      border: isSelected
                        ? `2px solid ${item.cardTheme.accentHex}`
                        : '1px solid rgba(255, 255, 255, 0.12)',
                      boxShadow: isSelected
                        ? `0 8px 20px -6px ${item.cardTheme.shadowRgba}`
                        : 'none',
                    }}
                  >
                    <CharacterAvatarThumb
                      avatarId={item.id}
                      avatarUrl={charImgUrl}
                      alt={item.fullName}
                      hydratedUrls={hydratedUrls}
                      className="w-full h-full"
                    />

                    {/* Contrast Scrim for Character Name */}
                    <div
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/92 via-black/48 to-transparent pointer-events-none"
                    />

                  {/* Selection Indicator */}
                  {isSelected && (
                    <span
                      className="absolute top-2 right-2 w-6 h-6 rounded-full flex items-center justify-center shadow-md border border-white/80"
                      style={{ backgroundColor: item.cardTheme.accentHex }}
                    >
                      <Check className="w-3.5 h-3.5 text-black" strokeWidth={3} />
                    </span>
                  )}

                  <div className="absolute inset-x-2 bottom-2 pointer-events-none">
                    <p className="text-[12px] font-bold text-white leading-tight truncate">
                      {item.label}
                    </p>
                    <p className="text-[10px] text-white/70 leading-tight truncate mt-0.5">
                      {item.series}
                    </p>
                  </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Bottom Actions */}
        <div className="grid grid-cols-2 gap-3 pt-3 shrink-0 border-t border-white/[0.08]">
          <button
            type="button"
            onClick={onClose}
            className="ios-spring-press min-h-[46px] rounded-2xl bg-white/10 hover:bg-white/16 border border-white/12 text-sm font-bold text-white cursor-pointer touch-manipulation"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="ios-spring-press min-h-[46px] rounded-2xl bg-[#E50914] hover:bg-[#f0141f] text-sm font-bold text-white shadow-[0_10px_24px_rgba(229,9,20,0.38)] cursor-pointer touch-manipulation"
          >
            Save Changes
          </button>
        </div>
      </form>
    </div>
  );

  if (typeof document === 'undefined') return modalContent;
  return createPortal(modalContent, document.body);
};
