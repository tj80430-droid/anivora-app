import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Layers,
  ListPlus,
  Loader2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { Anime, Episode } from '../types';
import {
  BatchUploadProgress,
  saveAnime,
  saveEpisodesInBatches,
} from '../services/firestoreService';

interface BulkSeasonEpisodesHelperProps {
  animeList: Anime[];
  selectedAnimeId: string;
  existingEpisodes: Episode[];
  onSelectAnime: (animeId: string) => void;
  onRefreshAnime: () => void;
  onEpisodesSaved: (targetAnimeId: string) => Promise<void> | void;
  onShowToast: (msg: string) => void;
}

interface ParsedBulkLine {
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  videoUrl: string;
  streamType: 'hls' | 'mp4' | 'embed';
}

function slugifySeriesId(title: string): string {
  const slug = title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug ? `anime-${slug}` : `anime-${Date.now()}`;
}

function detectStreamType(url: string): 'hls' | 'mp4' | 'embed' {
  const lower = url.toLowerCase();
  if (lower.includes('.m3u8')) return 'hls';
  if (/(?:youtube\.com|youtu\.be|dailymotion\.com|vimeo\.com)/i.test(lower)) return 'embed';
  return 'mp4';
}

export const BulkSeasonEpisodesHelper: React.FC<BulkSeasonEpisodesHelperProps> = ({
  animeList,
  selectedAnimeId,
  existingEpisodes,
  onSelectAnime,
  onRefreshAnime,
  onEpisodesSaved,
  onShowToast,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [targetMode, setTargetMode] = useState<'existing' | 'new'>('existing');
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newSeriesPoster, setNewSeriesPoster] = useState('');
  const [seasonNumber, setSeasonNumber] = useState<number>(1);
  const [startEpisodeNumber, setStartEpisodeNumber] = useState<number>(1);
  const [titlePrefix, setTitlePrefix] = useState<string>('Episode');
  const [quality, setQuality] = useState<NonNullable<Episode['quality']>>('1080p');
  const [audioLanguage, setAudioLanguage] = useState<string>('Hindi Dub');
  const [duration, setDuration] = useState<string>('24m');
  const [rawUrlsText, setRawUrlsText] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<BatchUploadProgress | null>(null);
  const [lastSavedSummary, setLastSavedSummary] = useState<string | null>(null);

  const selectedAnime = useMemo(
    () => animeList.find((a) => a.id === selectedAnimeId) || null,
    [animeList, selectedAnimeId]
  );

  const parsedEpisodes = useMemo<ParsedBulkLine[]>(() => {
    const safeSeason = Math.max(1, Math.floor(Number(seasonNumber) || 1));
    const safeStart = Math.max(1, Math.floor(Number(startEpisodeNumber) || 1));
    const prefix = titlePrefix.trim() || 'Episode';

    const lines = rawUrlsText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const results: ParsedBulkLine[] = [];
    let offset = 0;

    for (const line of lines) {
      let customTitle = '';
      let rawUrl = line;

      // Support optional "Custom Title | https://..." format
      if (line.includes('|')) {
        const parts = line.split('|');
        const maybeUrl = parts[parts.length - 1].trim();
        if (/^https?:\/\//i.test(maybeUrl)) {
          rawUrl = maybeUrl;
          customTitle = parts.slice(0, -1).join('|').trim();
        }
      }

      if (!/^https?:\/\/.+/i.test(rawUrl)) {
        continue;
      }

      const epNum = safeStart + offset;
      offset += 1;

      results.push({
        seasonNumber: safeSeason,
        episodeNumber: epNum,
        title: customTitle || `${prefix} ${epNum}`,
        videoUrl: rawUrl,
        streamType: detectStreamType(rawUrl),
      });
    }

    return results;
  }, [rawUrlsText, seasonNumber, startEpisodeNumber, titlePrefix]);

  const handleSaveBulkEpisodes = async () => {
    if (parsedEpisodes.length === 0) {
      onShowToast('Paste at least one valid http:// or https:// episode stream URL (one per line).');
      return;
    }

    let targetId = selectedAnimeId;
    let targetTitle = selectedAnime?.title || '';
    let targetThumb = selectedAnime?.posterUrl || selectedAnime?.bannerUrl || '';

    if (targetMode === 'new') {
      const cleanNewTitle = newSeriesTitle.trim();
      if (!cleanNewTitle) {
        onShowToast('Please enter a series/anime title first.');
        return;
      }
      // Reuse existing series if title already matches (case-insensitive)
      const matchedExisting = animeList.find(
        (a) => a.title.trim().toLowerCase() === cleanNewTitle.toLowerCase()
      );
      if (matchedExisting) {
        targetId = matchedExisting.id;
        targetTitle = matchedExisting.title;
        targetThumb = matchedExisting.posterUrl || matchedExisting.bannerUrl || newSeriesPoster.trim();
      } else {
        targetId = slugifySeriesId(cleanNewTitle);
        targetTitle = cleanNewTitle;
        targetThumb = newSeriesPoster.trim();
      }
    } else if (!targetId) {
      onShowToast('Select an existing series or switch to "New Series Title".');
      return;
    }

    setSaving(true);
    setLastSavedSummary(null);
    setProgress(null);

    try {
      // Create series document in Firestore first if creating a brand-new series
      if (
        targetMode === 'new' &&
        !animeList.some((a) => a.id === targetId)
      ) {
        const maxEp = parsedEpisodes.reduce((m, e) => Math.max(m, e.episodeNumber), 1);
        const maxSeason = parsedEpisodes.reduce((m, e) => Math.max(m, e.seasonNumber), 1);
        await saveAnime({
          id: targetId,
          title: targetTitle,
          description: `${targetTitle} — Season ${maxSeason} episodes streaming on AniVora.`,
          posterUrl: targetThumb,
          bannerUrl: targetThumb,
          rating: 4.8,
          releaseYear: new Date().getFullYear(),
          genres: ['Anime', 'Action'],
          totalSeasons: maxSeason,
          totalEpisodes: maxEp,
          audioLanguages: [audioLanguage],
          type: 'TV Series',
          status: 'Ongoing',
          category: 'Anime',
          published: true,
          isPopular: true,
          isTrending: true,
          isFeatured: false,
        });
        onRefreshAnime();
      }

      const episodeDocs: Episode[] = parsedEpisodes.map((item) => ({
        id: `${targetId}-s${item.seasonNumber}e${item.episodeNumber}`,
        animeId: targetId,
        seasonNumber: item.seasonNumber,
        episodeNumber: item.episodeNumber,
        title: item.title,
        description: `${targetTitle} — S${item.seasonNumber}·E${item.episodeNumber}`,
        duration: duration.trim() || '24m',
        thumbnailUrl: targetThumb,
        videoUrl: item.videoUrl,
        streamType: item.streamType,
        quality,
        audioLanguage,
        locked: false,
        isLocked: false,
        isPaid: false,
      }));

      const res = await saveEpisodesInBatches(
        episodeDocs,
        Math.max(50, episodeDocs.length),
        (p) => setProgress(p),
        {
          existingEpisodes: targetId === selectedAnimeId ? existingEpisodes : undefined,
        }
      );

      if (res.success) {
        const first = parsedEpisodes[0];
        const last = parsedEpisodes[parsedEpisodes.length - 1];
        const label = `Saved ${res.savedCount} episode${res.savedCount === 1 ? '' : 's'} (S${first.seasonNumber}·E${first.episodeNumber}–S${last.seasonNumber}·E${last.episodeNumber}) to "${targetTitle || targetId}"`;
        setLastSavedSummary(label);
        setRawUrlsText('');
        if (targetId !== selectedAnimeId) {
          onSelectAnime(targetId);
        }
        await onEpisodesSaved(targetId);
        onRefreshAnime();
        onShowToast(`✓ ${label}`);
      } else {
        onShowToast(`Partial save (${res.savedCount}/${episodeDocs.length}): ${res.errors[0] || 'Check Firestore permissions'}`);
      }
    } catch (err: any) {
      onShowToast('Bulk season save failed: ' + (err?.message || 'Permission denied'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="iphone-glass-panel rounded-3xl border border-purple-500/30 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition cursor-pointer text-left"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-purple-600/20 border border-purple-400/40 flex items-center justify-center text-purple-300 shrink-0">
            <ListPlus className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-black text-white tracking-tight">
                Bulk Season Episodes Helper
              </h3>
              <span className="px-2 py-0.5 rounded-md bg-purple-500/20 border border-purple-400/35 text-[10px] font-black text-purple-200 uppercase">
                1 URL / Line → S1·E1, S1·E2...
              </span>
            </div>
            <p className="text-[11px] text-neutral-400 truncate mt-0.5">
              Paste multiple episode stream URLs (one per line) to generate &amp; save ordered season episodes in Firestore.
            </p>
          </div>
        </div>

        <span className="p-1.5 rounded-xl bg-white/5 text-neutral-300 shrink-0">
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </span>
      </button>

      {expanded && (
        <div className="px-4 sm:px-5 pb-5 pt-2 border-t border-white/10 space-y-4">
          {/* Target Series Mode Toggle */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setTargetMode('existing')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition border ${
                targetMode === 'existing'
                  ? 'bg-purple-600 text-white border-purple-400'
                  : 'bg-neutral-900 text-neutral-300 border-white/10 hover:text-white'
              }`}
            >
              Use Selected Series ({selectedAnime?.title || 'Select Above'})
            </button>
            <button
              type="button"
              onClick={() => setTargetMode('new')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer transition border ${
                targetMode === 'new'
                  ? 'bg-purple-600 text-white border-purple-400'
                  : 'bg-neutral-900 text-neutral-300 border-white/10 hover:text-white'
              }`}
            >
              + Enter New Series / Anime Title
            </button>
          </div>

          {targetMode === 'new' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-300 mb-1">
                  Series / Anime Title *
                </label>
                <input
                  type="text"
                  value={newSeriesTitle}
                  onChange={(e) => setNewSeriesTitle(e.target.value)}
                  placeholder="e.g. Bleach: Thousand-Year Blood War"
                  className="w-full bg-neutral-900 border border-white/10 focus:border-purple-500 rounded-xl px-3.5 py-2.5 text-xs text-white outline-none"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-300 mb-1">
                  Poster / Thumbnail URL (Optional)
                </label>
                <input
                  type="url"
                  value={newSeriesPoster}
                  onChange={(e) => setNewSeriesPoster(e.target.value)}
                  placeholder="https://image.tmdb.org/t/p/w500/..."
                  className="w-full bg-neutral-900 border border-white/10 focus:border-purple-500 rounded-xl px-3.5 py-2.5 text-xs text-white outline-none"
                />
              </div>
            </div>
          )}

          {/* Season / Episode Numbering & Metadata Controls */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1">
                Season #
              </label>
              <input
                type="number"
                min={1}
                max={99}
                value={seasonNumber}
                onChange={(e) => setSeasonNumber(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="w-full bg-neutral-900 border border-white/10 focus:border-purple-500 rounded-xl px-3 py-2 text-xs font-black text-white outline-none tabular-nums"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1">
                Start Ep #
              </label>
              <input
                type="number"
                min={1}
                max={9999}
                value={startEpisodeNumber}
                onChange={(e) =>
                  setStartEpisodeNumber(Math.max(1, parseInt(e.target.value, 10) || 1))
                }
                className="w-full bg-neutral-900 border border-white/10 focus:border-purple-500 rounded-xl px-3 py-2 text-xs font-black text-white outline-none tabular-nums"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1">
                Title Prefix
              </label>
              <input
                type="text"
                value={titlePrefix}
                onChange={(e) => setTitlePrefix(e.target.value)}
                placeholder="Episode"
                className="w-full bg-neutral-900 border border-white/10 focus:border-purple-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1">
                Quality
              </label>
              <select
                value={quality}
                onChange={(e) => setQuality(e.target.value as NonNullable<Episode['quality']>)}
                className="w-full bg-neutral-900 border border-white/10 focus:border-purple-500 rounded-xl px-2.5 py-2 text-xs text-white outline-none"
              >
                <option value="1080p">1080p HD</option>
                <option value="720p">720p HD</option>
                <option value="4K HDR">4K HDR</option>
                <option value="480p">480p SD</option>
                <option value="Auto">Auto</option>
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1">
                Audio
              </label>
              <select
                value={audioLanguage}
                onChange={(e) => setAudioLanguage(e.target.value)}
                className="w-full bg-neutral-900 border border-white/10 focus:border-purple-500 rounded-xl px-2.5 py-2 text-xs text-white outline-none"
              >
                <option value="Hindi Dub">Hindi Dub</option>
                <option value="Dual Audio">Dual Audio</option>
                <option value="Japanese Sub">Japanese Sub</option>
                <option value="English Dub">English Dub</option>
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1">
                Duration
              </label>
              <input
                type="text"
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                placeholder="24m"
                className="w-full bg-neutral-900 border border-white/10 focus:border-purple-500 rounded-xl px-3 py-2 text-xs text-white outline-none"
              />
            </div>
          </div>

          {/* Multi-line Episode Stream URLs Textarea */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label className="text-[10px] font-bold uppercase tracking-wider text-neutral-300">
                Episode Stream URLs (One URL per line — optional: <span className="text-purple-300">Episode Title | https://...</span>)
              </label>
              {rawUrlsText.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => setRawUrlsText('')}
                  className="text-[10px] font-bold text-neutral-400 hover:text-rose-300 flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" /> Clear
                </button>
              )}
            </div>
            <textarea
              rows={5}
              value={rawUrlsText}
              onChange={(e) => setRawUrlsText(e.target.value)}
              placeholder={
                'https://cdn.example.com/streams/episode-1.mp4\nhttps://cdn.example.com/streams/episode-2.mp4\nhttps://cdn.example.com/streams/episode-3.m3u8'
              }
              className="w-full bg-neutral-950 border border-white/10 focus:border-purple-500 rounded-2xl p-3.5 text-xs font-mono text-white placeholder-neutral-600 outline-none resize-y"
            />
          </div>

          {/* Live Parsed Preview */}
          {parsedEpisodes.length > 0 && (
            <div className="rounded-2xl bg-neutral-950/90 border border-white/10 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-black text-purple-300 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5" />
                  Preview: {parsedEpisodes.length} Ordered Episode
                  {parsedEpisodes.length === 1 ? '' : 's'} Ready
                </span>
                <span className="text-neutral-400 font-mono text-[10px] tabular-nums">
                  S{parsedEpisodes[0].seasonNumber}·E{parsedEpisodes[0].episodeNumber} → S
                  {parsedEpisodes[parsedEpisodes.length - 1].seasonNumber}·E
                  {parsedEpisodes[parsedEpisodes.length - 1].episodeNumber}
                </span>
              </div>
              <div className="max-h-40 overflow-y-auto divide-y divide-white/5 pr-1">
                {parsedEpisodes.slice(0, 25).map((ep) => (
                  <div
                    key={`preview-s${ep.seasonNumber}e${ep.episodeNumber}`}
                    className="py-1.5 flex items-center gap-2.5 text-[11px]"
                  >
                    <span className="px-2 py-0.5 rounded-md bg-purple-600/25 border border-purple-400/35 text-purple-200 font-black tabular-nums shrink-0">
                      S{ep.seasonNumber}·E{ep.episodeNumber}
                    </span>
                    <span className="font-bold text-white truncate max-w-[160px] shrink-0">
                      {ep.title}
                    </span>
                    <span className="text-[10px] font-mono text-neutral-400 truncate flex-1">
                      {ep.videoUrl}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-white/5 text-[9px] font-bold text-neutral-300 uppercase shrink-0">
                      {ep.streamType}
                    </span>
                  </div>
                ))}
                {parsedEpisodes.length > 25 && (
                  <p className="pt-2 text-[10px] text-neutral-400 text-center">
                    + {parsedEpisodes.length - 25} more episode(s) queued...
                  </p>
                )}
              </div>
            </div>
          )}

          {lastSavedSummary && (
            <div className="p-3 rounded-2xl bg-emerald-500/15 border border-emerald-400/35 text-xs font-bold text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{lastSavedSummary}</span>
            </div>
          )}

          {/* Save Action Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <p className="text-[11px] text-neutral-400">
              Saves cleanly to Firestore (`anime/{'{id}'}/episodes` &amp; `episodes`) without overwriting other seasons.
            </p>
            <button
              type="button"
              disabled={saving || parsedEpisodes.length === 0}
              onClick={() => void handleSaveBulkEpisodes()}
              className="min-h-[42px] px-5 py-2.5 rounded-2xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:brightness-110 disabled:opacity-45 text-xs font-black text-white flex items-center justify-center gap-2 shadow-lg cursor-pointer disabled:cursor-not-allowed shrink-0"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>
                    {progress
                      ? `Saving ${progress.savedEpisodes}/${progress.totalEpisodes}...`
                      : 'Saving Episodes...'}
                  </span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>
                    Save {parsedEpisodes.length > 0 ? `${parsedEpisodes.length} ` : ''}Season Episode
                    {parsedEpisodes.length === 1 ? '' : 's'}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
