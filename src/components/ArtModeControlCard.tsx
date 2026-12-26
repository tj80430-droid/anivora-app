import React, { useCallback, useEffect, useState } from 'react';
import { Check, Palette, RotateCcw, Sparkles } from 'lucide-react';
import {
  ACCENT_GLOW_THEMES,
  AccentGlowThemeId,
  ArtGlowIntensity,
  saveCmsSiteConfig,
  useCmsSiteConfig,
} from '../services/cmsConfigService';

interface ArtModeControlCardProps {
  compact?: boolean;
  embedded?: boolean;
  onShowToast?: (msg: string) => void;
  onOpenFullBranding?: () => void;
}

const INTENSITY_OPTIONS: { id: ArtGlowIntensity; label: string }[] = [
  { id: 'subtle', label: 'Subtle' },
  { id: 'vivid', label: 'Vivid' },
  { id: 'radiant', label: 'Radiant' },
];

const QUICK_ART_PRESETS: AccentGlowThemeId[] = [
  'aurora-prism',
  'apple-intelligence',
  'sunset-synth',
  'crimson-violet',
  'emerald-cyber',
  'ice-cyan',
];

export const ArtModeControlCard: React.FC<ArtModeControlCardProps> = ({
  compact = false,
  embedded = false,
  onShowToast,
  onOpenFullBranding,
}) => {
  const cmsConfig = useCmsSiteConfig();
  const [artEnabled, setArtEnabled] = useState<boolean>(Boolean(cmsConfig.branding.artModeEnabled));
  const [accentTheme, setAccentTheme] = useState<AccentGlowThemeId>(
    cmsConfig.branding.accentTheme || 'aurora-prism'
  );
  const [customGlowHex, setCustomGlowHex] = useState<string>(
    cmsConfig.branding.customGlowHex || ACCENT_GLOW_THEMES['crimson-violet'].primaryHex
  );
  const [intensity, setIntensity] = useState<ArtGlowIntensity>(
    cmsConfig.branding.artGlowIntensity || 'vivid'
  );
  const [syncState, setSyncState] = useState<'idle' | 'saving' | 'synced' | 'local'>('idle');

  useEffect(() => {
    setArtEnabled(Boolean(cmsConfig.branding.artModeEnabled));
    setAccentTheme(cmsConfig.branding.accentTheme || 'crimson-violet');
    setCustomGlowHex(
      cmsConfig.branding.customGlowHex || ACCENT_GLOW_THEMES['crimson-violet'].primaryHex
    );
    setIntensity(cmsConfig.branding.artGlowIntensity || 'vivid');
  }, [
    cmsConfig.branding.artModeEnabled,
    cmsConfig.branding.accentTheme,
    cmsConfig.branding.customGlowHex,
    cmsConfig.branding.artGlowIntensity,
  ]);

  const activePreset =
    ACCENT_GLOW_THEMES[accentTheme] || ACCENT_GLOW_THEMES['aurora-prism'];

  const persistBrandingPatch = useCallback(
    async (
      patch: Partial<{
        artModeEnabled: boolean;
        accentTheme: AccentGlowThemeId;
        customGlowHex: string;
        artGlowIntensity: ArtGlowIntensity;
      }>,
      toastText?: string
    ) => {
      setSyncState('saving');
      try {
        const nextTheme = patch.accentTheme ?? accentTheme;
        const nextHex =
          patch.customGlowHex ??
          customGlowHex ??
          ACCENT_GLOW_THEMES[nextTheme].primaryHex;
        const { syncedRemote } = await saveCmsSiteConfig({
          branding: {
            ...cmsConfig.branding,
            artModeEnabled: patch.artModeEnabled ?? artEnabled,
            accentTheme: nextTheme,
            customGlowHex: nextHex,
            artGlowIntensity: patch.artGlowIntensity ?? intensity,
          },
        });
        setSyncState(syncedRemote ? 'synced' : 'local');
        if (toastText) {
          onShowToast?.(
            syncedRemote ? `${toastText} (Synced to Firebase)` : toastText
          );
        }
      } catch {
        setSyncState('local');
      }
    },
    [accentTheme, artEnabled, cmsConfig.branding, customGlowHex, intensity, onShowToast]
  );

  const handleToggleArtMode = useCallback(() => {
    const nextEnabled = !artEnabled;
    // When turning Art Mode ON for the first time from default crimson, keep user's preset or switch cleanly
    setArtEnabled(nextEnabled);
    void persistBrandingPatch(
      { artModeEnabled: nextEnabled },
      nextEnabled
        ? `Art / Multi-Color Mode enabled (${activePreset.label})`
        : 'Art / Multi-Color Mode turned off'
    );
  }, [activePreset.label, artEnabled, persistBrandingPatch]);

  const handleSelectPreset = useCallback(
    (presetId: AccentGlowThemeId) => {
      const preset = ACCENT_GLOW_THEMES[presetId];
      if (!preset) return;
      setAccentTheme(presetId);
      setCustomGlowHex(preset.primaryHex);
      // Selecting a multi-color preset also activates Art Mode if it wasn't on yet
      const nextEnabled = true;
      setArtEnabled(nextEnabled);
      void persistBrandingPatch(
        {
          accentTheme: presetId,
          customGlowHex: preset.primaryHex,
          artModeEnabled: nextEnabled,
        },
        `Applied ${preset.label} multi-color theme`
      );
    },
    [persistBrandingPatch]
  );

  const handleSelectIntensity = useCallback(
    (nextIntensity: ArtGlowIntensity) => {
      setIntensity(nextIntensity);
      void persistBrandingPatch(
        { artGlowIntensity: nextIntensity },
        `Art glow intensity set to ${nextIntensity}`
      );
    },
    [persistBrandingPatch]
  );

  const handleCustomHexCommit = useCallback(
    (hex: string) => {
      setCustomGlowHex(hex);
      if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hex.trim())) {
        void persistBrandingPatch({ customGlowHex: hex.trim() });
      }
    },
    [persistBrandingPatch]
  );

  const handleResetDefault = useCallback(() => {
    const defPreset = ACCENT_GLOW_THEMES['crimson-violet'];
    setArtEnabled(false);
    setAccentTheme('crimson-violet');
    setCustomGlowHex(defPreset.primaryHex);
    setIntensity('vivid');
    void persistBrandingPatch(
      {
        artModeEnabled: false,
        accentTheme: 'crimson-violet',
        customGlowHex: defPreset.primaryHex,
        artGlowIntensity: 'vivid',
      },
      'Reset to standard AniVora glass theme'
    );
  }, [persistBrandingPatch]);

  const activeGradient = `linear-gradient(125deg, ${customGlowHex || activePreset.primaryHex}, ${activePreset.quaternaryHex}, ${activePreset.secondaryHex}, ${activePreset.tertiaryHex})`;

  if (embedded) {
    return (
      <div
        aria-label="Art and Multi-Color Mode Controls"
        className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-3.5 border-t border-white/10"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 border transition-colors duration-200"
            style={{
              background: artEnabled
                ? `linear-gradient(135deg, ${customGlowHex}38, ${activePreset.secondaryHex}30)`
                : 'rgba(255, 255, 255, 0.06)',
              borderColor: artEnabled ? `${activePreset.secondaryHex}66` : 'rgba(255, 255, 255, 0.14)',
            }}
          >
            <Sparkles
              className="w-4 h-4"
              style={{ color: artEnabled ? activePreset.secondaryHex : '#d4d4d8' }}
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs sm:text-[13px] font-bold text-white tracking-tight whitespace-nowrap">
                Art / Multi-Color Mode
              </span>
              <span className="text-[11px] font-medium text-neutral-400 truncate">
                {artEnabled ? `After · ${activePreset.label}` : 'Before · Standard Glass'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between lg:justify-end gap-2.5 flex-wrap">
          <div className="flex items-center gap-1.5" role="group" aria-label="Quick color presets">
            {QUICK_ART_PRESETS.map((pid) => {
              const preset = ACCENT_GLOW_THEMES[pid];
              const isSelected = accentTheme === pid && artEnabled;
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => handleSelectPreset(pid)}
                  title={preset.label}
                  aria-label={`Apply ${preset.label} theme`}
                  className={`touch-manipulation w-7 h-7 rounded-full p-[2px] cursor-pointer transition-transform duration-150 active:scale-95 flex items-center justify-center ${
                    isSelected
                      ? 'ring-2 ring-white/90 scale-105'
                      : 'opacity-80 hover:opacity-100 hover:scale-105'
                  }`}
                  style={{
                    background: `linear-gradient(135deg, ${preset.primaryHex}, ${preset.secondaryHex}, ${preset.tertiaryHex})`,
                  }}
                >
                  {isSelected && <Check className="w-3 h-3 text-white drop-shadow" strokeWidth={3} />}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              role="switch"
              aria-checked={artEnabled}
              aria-label="Toggle Art Multi-Color Mode"
              data-active={artEnabled ? 'true' : 'false'}
              onClick={handleToggleArtMode}
              className="anivora-art-toggle touch-manipulation shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
            >
              <span className="anivora-art-toggle-halo" aria-hidden="true" />
              <span className="anivora-art-toggle-track" aria-hidden="true">
                <span className="anivora-art-toggle-track-glow" />
              </span>
              <span className="anivora-art-toggle-thumb" aria-hidden="true">
                <span className="anivora-art-toggle-thumb-core" />
              </span>
            </button>

            {onOpenFullBranding && (
              <button
                type="button"
                onClick={onOpenFullBranding}
                className="iphone-glass-btn touch-manipulation min-h-[36px] px-3 py-1.5 rounded-xl text-[11px] font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5"
              >
                <Palette className="w-3.5 h-3.5" />
                <span>Colors</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (compact) {
    return (
      <section
        aria-label="Art and Multi-Color Mode Controls"
        className="iphone-glass-panel rounded-3xl p-4 sm:p-5 relative overflow-hidden"
      >
        {/* Subtle top prismatic hairline when Art Mode is ON */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[2px] transition-opacity duration-300"
          style={{
            background: activeGradient,
            opacity: artEnabled ? 0.95 : 0,
          }}
        />

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border transition-colors duration-200"
              style={{
                background: artEnabled
                  ? `linear-gradient(135deg, ${customGlowHex}38, ${activePreset.secondaryHex}30)`
                  : 'rgba(255, 255, 255, 0.06)',
                borderColor: artEnabled ? `${activePreset.secondaryHex}66` : 'rgba(255, 255, 255, 0.14)',
              }}
            >
              <Sparkles
                className="w-5 h-5"
                style={{ color: artEnabled ? activePreset.secondaryHex : '#d4d4d8' }}
              />
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm sm:text-[15px] font-bold text-white tracking-tight">
                  Art / Multi-Color Mode
                </h2>
                <span className="text-[11px] font-semibold text-neutral-400">
                  {artEnabled ? `After · ${activePreset.label}` : 'Before · Standard Glass'}
                </span>
              </div>
              <p className="text-xs text-neutral-400 mt-0.5 truncate">
                iPhone-style glowing multi-color accents &amp; ambient aura synced live across AniVora
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between lg:justify-end gap-3 flex-wrap">
            {/* Quick Multi-Color Swatches */}
            <div className="flex items-center gap-1.5" role="group" aria-label="Quick color presets">
              {QUICK_ART_PRESETS.map((pid) => {
                const preset = ACCENT_GLOW_THEMES[pid];
                const isSelected = accentTheme === pid && artEnabled;
                return (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => handleSelectPreset(pid)}
                    title={preset.label}
                    aria-label={`Apply ${preset.label} theme`}
                    className={`touch-manipulation w-8 h-8 rounded-full p-[2px] cursor-pointer transition-transform duration-150 active:scale-95 flex items-center justify-center ${
                      isSelected
                        ? 'ring-2 ring-white/90 scale-105'
                        : 'opacity-80 hover:opacity-100 hover:scale-105'
                    }`}
                    style={{
                      background: `linear-gradient(135deg, ${preset.primaryHex}, ${preset.secondaryHex}, ${preset.tertiaryHex})`,
                    }}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5 text-white drop-shadow" strokeWidth={3} />}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2.5">
              {/* Glowing iPhone Toggle */}
              <button
                type="button"
                role="switch"
                aria-checked={artEnabled}
                aria-label="Toggle Art Multi-Color Mode"
                data-active={artEnabled ? 'true' : 'false'}
                onClick={handleToggleArtMode}
                className="anivora-art-toggle shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <span className="anivora-art-toggle-halo" aria-hidden="true" />
                <span className="anivora-art-toggle-track" aria-hidden="true">
                  <span className="anivora-art-toggle-track-glow" />
                </span>
                <span className="anivora-art-toggle-thumb" aria-hidden="true">
                  <span className="anivora-art-toggle-thumb-core" />
                </span>
              </button>

              {onOpenFullBranding && (
                <button
                  type="button"
                  onClick={onOpenFullBranding}
                  className="iphone-glass-btn touch-manipulation min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5"
                >
                  <Palette className="w-3.5 h-3.5" />
                  <span>Colors</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Art and Multi-Color Mode Studio"
      className="iphone-glass-panel rounded-3xl p-5 sm:p-6 space-y-6 relative overflow-hidden"
    >
      {/* Top Multi-Color Prismatic Edge */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[2px] transition-opacity duration-300"
        style={{
          background: activeGradient,
          opacity: artEnabled ? 1 : 0,
        }}
      />

      {/* Interactive BEFORE / AFTER (ART MODE) Centerpiece Stage */}
      <div className="rounded-2xl bg-[#07080f] border border-white/12 p-5 sm:p-6 relative overflow-hidden">
        {/* Soft GPU-only ambient glow preview inside stage */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 transition-opacity duration-300"
          style={{
            opacity: artEnabled ? 1 : 0,
            background: `radial-gradient(60% 90% at 18% 20%, ${customGlowHex}30 0%, transparent 65%), radial-gradient(55% 85% at 85% 75%, ${activePreset.secondaryHex}2a 0%, transparent 65%)`,
          }}
        />

        <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2 text-xs text-neutral-400">
              <span>{artEnabled ? 'After (Art Mode)' : 'Before (Standard)'}</span>
              <span aria-hidden="true">·</span>
              <span>{activePreset.label}</span>
              {syncState === 'synced' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-300">Synced to Firebase</span>
                </>
              )}
            </div>
            <h3 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              Art / Multi-Color Mode
            </h3>
            <p className="text-xs text-neutral-300/85 max-w-xl leading-relaxed">
              Toggle smooth iPhone-style multi-color glass accents and ambient highlights across AniVora. Video playback stays pure #000000 with zero frame drops.
            </p>
          </div>

          {/* Centerpiece Glowing Toggle Control */}
          <div className="flex items-center gap-3.5 shrink-0 self-start sm:self-center">
            <span
              className={`text-xs font-semibold transition-colors whitespace-nowrap ${
                !artEnabled ? 'text-white' : 'text-neutral-500'
              }`}
            >
              Before
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={artEnabled}
              aria-label="Enable Art Multi-Color Mode"
              data-active={artEnabled ? 'true' : 'false'}
              onClick={handleToggleArtMode}
              className="anivora-art-toggle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
            >
              <span className="anivora-art-toggle-halo" aria-hidden="true" />
              <span className="anivora-art-toggle-track" aria-hidden="true">
                <span className="anivora-art-toggle-track-glow" />
              </span>
              <span className="anivora-art-toggle-thumb" aria-hidden="true">
                <span className="anivora-art-toggle-thumb-core" />
              </span>
            </button>
            <span
              className={`text-xs font-semibold transition-colors whitespace-nowrap ${
                artEnabled ? 'text-white' : 'text-neutral-500'
              }`}
            >
              Art Mode
            </span>
          </div>
        </div>

        {/* Live Mini iPhone Dock & Button Preview */}
        <div className="relative z-10 mt-5 pt-4 border-t border-white/10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 flex-wrap">
            <div
              className="px-4 py-2 rounded-full text-xs font-semibold text-white transition-[transform,opacity,background-color,border-color] duration-150 border"
              style={
                artEnabled
                  ? {
                      background: `linear-gradient(125deg, ${customGlowHex}e8, ${activePreset.quaternaryHex}dc, ${activePreset.secondaryHex}d8)`,
                      borderColor: 'rgba(255,255,255,0.45)',
                      boxShadow: `0 6px 20px ${customGlowHex}55`,
                    }
                  : {
                      background: 'linear-gradient(180deg, rgba(255,64,74,0.92), rgba(229,9,20,0.88))',
                      borderColor: 'rgba(255,195,200,0.38)',
                    }
              }
            >
              Watch Now
            </div>
            <div
              className="px-3.5 py-2 rounded-full text-xs font-medium text-white/95 border transition-[transform,opacity,background-color,border-color] duration-150"
              style={
                artEnabled
                  ? {
                      background: `linear-gradient(135deg, ${customGlowHex}28, rgba(20,22,32,0.72), ${activePreset.secondaryHex}24)`,
                      borderColor: `${activePreset.secondaryHex}66`,
                    }
                  : {
                      background: 'rgba(255,255,255,0.08)',
                      borderColor: 'rgba(255,255,255,0.2)',
                    }
              }
            >
              Floating Glass Dock
            </div>
          </div>

          <div className="flex items-center gap-1.5" aria-label="Active spectrum colors">
            {[
              customGlowHex || activePreset.primaryHex,
              activePreset.secondaryHex,
              activePreset.tertiaryHex,
              activePreset.quaternaryHex,
            ].map((hex, idx) => (
              <span
                key={`${hex}-${idx}`}
                className="w-4 h-4 rounded-full border border-white/30"
                style={{ backgroundColor: hex }}
                title={hex}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Multi-Color Theme Presets Grid */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h4 className="text-xs font-bold text-neutral-200 tracking-wide">
            Multi-Color Spectrum Presets
          </h4>
          <button
            type="button"
            onClick={handleResetDefault}
            className="iphone-glass-btn touch-manipulation min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-medium text-neutral-200 hover:text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset Standard</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {Object.values(ACCENT_GLOW_THEMES).map((preset) => {
            const isSelected = accentTheme === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset.id)}
                className={`touch-manipulation min-h-[76px] p-3.5 rounded-2xl border text-left cursor-pointer transition-transform duration-150 active:scale-[0.98] flex flex-col justify-between gap-2.5 ${
                  isSelected
                    ? 'bg-white/[0.11] border-white/60'
                    : 'bg-[#12131c] border-white/10 hover:border-white/30'
                }`}
                style={
                  isSelected && artEnabled
                    ? {
                        borderColor: `${preset.secondaryHex}99`,
                        boxShadow: `0 8px 22px ${preset.primaryHex}28`,
                      }
                    : undefined
                }
              >
                <div className="flex items-center justify-between gap-2 w-full">
                  <div
                    className="h-2.5 flex-1 rounded-full"
                    style={{
                      background: `linear-gradient(90deg, ${preset.primaryHex}, ${preset.secondaryHex}, ${preset.tertiaryHex}, ${preset.quaternaryHex})`,
                    }}
                  />
                  {isSelected && (
                    <Check className="w-3.5 h-3.5 text-white shrink-0" strokeWidth={2.75} />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-white truncate">{preset.label}</p>
                  {preset.tagline && (
                    <p className="text-[11px] text-neutral-400 truncate mt-0.5">{preset.tagline}</p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Glow Intensity & Custom Primary Color */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-white/10">
        <div className="space-y-2">
          <label className="block text-xs font-semibold text-neutral-300">
            Ambient Glow Intensity
          </label>
          <div
            role="radiogroup"
            aria-label="Ambient Glow Intensity"
            className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-[#0b0c14] border border-white/10"
          >
            {INTENSITY_OPTIONS.map((opt) => {
              const active = intensity === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => handleSelectIntensity(opt.id)}
                  className={`touch-manipulation min-h-[40px] px-3 py-2 rounded-xl text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-white/16 text-white border border-white/30'
                      : 'text-neutral-400 hover:text-white border border-transparent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <label
            htmlFor="art-mode-custom-hex"
            className="block text-xs font-semibold text-neutral-300"
          >
            Custom Primary Accent Hex
          </label>
          <div className="flex items-center gap-2.5">
            <input
              type="color"
              aria-label="Pick Custom Primary Accent Color"
              value={
                /^#[0-9a-fA-F]{6}$/.test(customGlowHex)
                  ? customGlowHex
                  : activePreset.primaryHex
              }
              onChange={(e) => handleCustomHexCommit(e.target.value)}
              className="w-11 h-11 rounded-xl bg-transparent border border-white/20 cursor-pointer shrink-0 p-0.5"
            />
            <input
              id="art-mode-custom-hex"
              type="text"
              value={customGlowHex}
              onChange={(e) => handleCustomHexCommit(e.target.value)}
              placeholder="#FF2A85"
              className="iphone-glass-input flex-1 min-h-[44px] rounded-xl px-3.5 py-2 text-xs font-mono text-white outline-none uppercase"
            />
          </div>
        </div>
      </div>
    </section>
  );
};
