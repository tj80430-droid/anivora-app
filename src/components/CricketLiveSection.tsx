import React, { useEffect, useMemo, useState } from 'react';
import { Play, Radio, Trophy, Tv } from 'lucide-react';
import { LiveChannel } from '../types';
import {
  VERIFIED_CRICKET_LIVE_CHANNELS,
  getCricketMasterChannels,
  isCricketBroadcastChannel,
  isDeadOrBlockedCricketUrl,
  subscribeToCricketMasterChannels,
} from '../services/firestoreService';
import { useI18n } from '../i18n/I18nContext';

interface CricketLiveSectionProps {
  allLiveChannels: LiveChannel[];
  searchQuery: string;
  onSelectChannel: (channel: LiveChannel, playlistContext: LiveChannel[]) => void;
  onBackToAll: () => void;
  onOpenSportsCategory?: () => void;
  onCountChange?: (count: number) => void;
}

const CricketPosterThumb: React.FC<{ name: string; logoUrl?: string }> = React.memo(
  ({ name, logoUrl }) => {
    const [failed, setFailed] = useState(false);
    const trimmed = typeof logoUrl === 'string' ? logoUrl.trim() : '';

    useEffect(() => {
      setFailed(false);
    }, [trimmed]);

    const initials = useMemo(() => {
      const words = (name || 'CR')
        .replace(/\([^)]*\)/g, ' ')
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (words.length === 0) return 'CR';
      if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
      return (words[0][0] + words[1][0]).toUpperCase();
    }, [name]);

    if (!trimmed || failed) {
      return (
        <div className="relative w-full h-full bg-gradient-to-br from-emerald-950/90 via-[#071811] to-black flex flex-col items-center justify-center p-3 text-center select-none overflow-hidden">
          <div className="relative z-10 w-12 h-12 rounded-2xl border border-emerald-400/35 bg-emerald-500/15 flex items-center justify-center mb-1.5 text-emerald-300">
            <span className="text-sm font-black tracking-wider">{initials}</span>
          </div>
          <span className="relative z-10 text-[9px] font-bold text-white/90 line-clamp-1 max-w-[92%] tracking-wide">
            {name}
          </span>
        </div>
      );
    }

    return (
      <div className="w-full h-full bg-gradient-to-b from-[#0f1c16] to-[#080a0b] flex items-center justify-center p-3">
        <img
          src={trimmed}
          alt={name}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="max-w-full max-h-full object-contain group-hover:scale-105 transition-transform duration-200"
        />
      </div>
    );
  }
);
CricketPosterThumb.displayName = 'CricketPosterThumb';

export const CricketLiveSection: React.FC<CricketLiveSectionProps> = ({
  allLiveChannels,
  searchQuery,
  onSelectChannel,
  onBackToAll,
  onCountChange,
}) => {
  const { t } = useI18n();
  const [customCricketChannels, setCustomCricketChannels] = useState<LiveChannel[]>(
    VERIFIED_CRICKET_LIVE_CHANNELS
  );

  useEffect(() => {
    void getCricketMasterChannels().then(setCustomCricketChannels);
    const unsub = subscribeToCricketMasterChannels(setCustomCricketChannels);
    return () => unsub();
  }, []);

  const customIdSet = useMemo(
    () => new Set(customCricketChannels.map((c) => c.id)),
    [customCricketChannels]
  );

  const broadcastCricketChannels = useMemo(() => {
    return allLiveChannels.filter((ch) => isCricketBroadcastChannel(ch));
  }, [allLiveChannels]);

  const combinedCricketChannels = useMemo(() => {
    const merged: LiveChannel[] = [];
    const seenKeys = new Set<string>();

    const pushUnique = (ch: LiveChannel) => {
      const urlKey = (ch.streamUrl || '').trim();
      if (!urlKey || isDeadOrBlockedCricketUrl(urlKey)) return;
      const nameKey = `${(ch.name || '').toLowerCase().trim()}::${urlKey}`;
      if (seenKeys.has(nameKey)) return;
      seenKeys.add(nameKey);
      merged.push(ch);
    };

    for (const c of customCricketChannels) pushUnique(c);
    for (const v of VERIFIED_CRICKET_LIVE_CHANNELS) pushUnique(v);
    for (const b of broadcastCricketChannels) pushUnique(b);
    return merged;
  }, [customCricketChannels, broadcastCricketChannels]);

  useEffect(() => {
    onCountChange?.(combinedCricketChannels.length);
  }, [combinedCricketChannels.length, onCountChange]);

  const filteredList = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return combinedCricketChannels;
    return combinedCricketChannels.filter(
      (ch) =>
        ch.name.toLowerCase().includes(q) ||
        (ch.groupTitle && ch.groupTitle.toLowerCase().includes(q)) ||
        (ch.language && ch.language.toLowerCase().includes(q))
    );
  }, [combinedCricketChannels, searchQuery]);

  return (
    <div className="space-y-4">
      {/* Compact Status Bar */}
      <div className="flex items-center justify-between px-1 text-[11px] text-neutral-400">
        <span className="tabular-nums font-medium">
          {t('hub.showingCricket', { count: filteredList.length })}
        </span>
        <button
          type="button"
          onClick={onBackToAll}
          className="text-[11px] font-bold text-emerald-400 hover:text-emerald-300 flex items-center gap-1 cursor-pointer whitespace-nowrap"
        >
          <Tv className="w-3.5 h-3.5" /> {t('hub.backToLiveTv')}
        </button>
      </div>

      {/* Cricket Channel Grid */}
      {filteredList.length === 0 ? (
        <div className="text-center py-12 iphone-glass-panel rounded-3xl p-6 space-y-2.5">
          <Trophy className="w-8 h-8 text-emerald-400 mx-auto" />
          <p className="text-xs font-bold text-white">{t('hub.noCricketMatch')}</p>
          <p className="text-[11px] text-neutral-400 max-w-xs mx-auto">
            {t('hub.noCricketMatchDesc')}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 tv-widescreen-grid">
          {filteredList.map((channel) => {
            const isMasterCustom = customIdSet.has(channel.id);
            return (
              <button
                key={`cricket-${channel.id}-${channel.streamUrl}`}
                type="button"
                onClick={() => onSelectChannel(channel, filteredList)}
                className="group iphone-glass-channel-card rounded-3xl overflow-hidden cursor-pointer flex flex-col text-left style-touch focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                <div className="relative aspect-video w-full overflow-hidden bg-[#080b09] flex items-center justify-center">
                  <CricketPosterThumb name={channel.name} logoUrl={channel.logoUrl} />

                  <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded-lg bg-black/70 border border-emerald-400/40 text-[8px] font-bold text-emerald-300 tracking-wider flex items-center gap-1 shadow-sm">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    {t('hub.cricketLiveBadge')}
                  </div>

                  <div className="hidden sm:flex absolute inset-0 items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-150 bg-black/45">
                    <div className="w-10 h-10 rounded-full bg-emerald-500 flex items-center justify-center shadow-lg text-black">
                      <Play className="w-4 h-4 fill-black ml-0.5" />
                    </div>
                  </div>
                </div>

                <div className="p-2.5 flex-1 w-full flex flex-col justify-between">
                  <div>
                    <h3 className="text-[11.5px] font-bold text-white truncate mb-0.5" title={channel.name}>
                      {channel.name}
                    </h3>
                    <p className="text-[10px] font-medium text-neutral-400 truncate">
                      {isMasterCustom ? t('hub.cricketMaster') : t('hub.cricketLiveBadge')}
                      {channel.language ? ` · ${channel.language}` : ''}
                    </p>
                  </div>

                  <div className="mt-2 pt-1.5 border-t border-white/10 flex items-center justify-between text-[10px] text-neutral-400">
                    <span className="truncate max-w-[60%] font-mono text-[9px] text-neutral-400 tabular-nums">
                      <Radio className="w-2.5 h-2.5 inline mr-1 text-emerald-400" />
                      {channel.viewerCount || t('common.live')}
                    </span>
                    <span className="text-emerald-400 font-bold whitespace-nowrap">{t('hub.watchArrow')}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
