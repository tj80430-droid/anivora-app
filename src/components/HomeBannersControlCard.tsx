import React, { useState } from 'react';
import { Megaphone, Send, Trash2 } from 'lucide-react';
import { useCmsSiteConfig } from '../services/cmsConfigService';
import {
  deleteSponsoredBanner,
  deleteTelegramBanner,
  saveSponsoredBanner,
  saveTelegramBanner,
  useSponsoredBannerState,
  useTelegramBannerState,
} from '../services/homeBannersService';

interface HomeBannersControlCardProps {
  onOpenAdsStudio?: () => void;
  onOpenTelegramEditor?: () => void;
  onShowToast?: (message: string) => void;
}

export const HomeBannersControlCard: React.FC<HomeBannersControlCardProps> = ({
  onOpenAdsStudio,
  onOpenTelegramEditor,
  onShowToast,
}) => {
  const cmsConfig = useCmsSiteConfig();
  const { banner: sponsoredBanner, ads: managedAds } = useSponsoredBannerState();
  const { banner: telegramBanner } = useTelegramBannerState();
  const [bannerBusy, setBannerBusy] = useState(false);

  return (
    <div className="iphone-glass-panel rounded-3xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/10">
        <div>
          <h3 className="text-sm sm:text-base font-black text-white flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-amber-400 shrink-0" />
            Home Banners Control (Sponsored Ad &amp; Official Telegram)
          </h3>
          <p className="text-xs text-neutral-400 mt-0.5">
            Live Firestore switches with zero hardcoded fallback. Turning OFF or deleting removes blank space on Home immediately.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {/* Sponsored Ad Banner Quick Control */}
        <div className="iphone-glass-surface rounded-2xl border border-amber-500/25 p-4 flex flex-col justify-between gap-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs sm:text-[13px] font-black text-amber-300">Sponsored Ad Banner</span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase border ${
                    sponsoredBanner.enabled
                      ? 'bg-emerald-500/20 border-emerald-400/35 text-emerald-300'
                      : 'bg-white/5 border-white/10 text-neutral-400'
                  }`}
                >
                  {sponsoredBanner.enabled ? 'ON' : 'OFF'}
                </span>
              </div>
              <p className="text-[11px] text-neutral-300/85 truncate mt-1">
                {sponsoredBanner.title ||
                  (managedAds.filter((a) => a.enabled).length > 0
                    ? `${managedAds.filter((a) => a.enabled).length} active ad(s) in library`
                    : 'Empty — hidden on Home')}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={sponsoredBanner.enabled}
              disabled={bannerBusy}
              onClick={async () => {
                setBannerBusy(true);
                try {
                  const next = !sponsoredBanner.enabled;
                  const { syncedRemote } = await saveSponsoredBanner({ ...sponsoredBanner, enabled: next });
                  onShowToast?.(
                    syncedRemote
                      ? next
                        ? 'Sponsored Ad Banner turned ON (Synced to Firestore).'
                        : 'Sponsored Ad Banner turned OFF (hidden on Home & synced).'
                      : next
                        ? 'Sponsored Ad Banner turned ON.'
                        : 'Sponsored Ad Banner turned OFF.'
                  );
                } catch (err: unknown) {
                  onShowToast?.(
                    err instanceof Error ? err.message : 'Failed to update Sponsored Banner.'
                  );
                } finally {
                  setBannerBusy(false);
                }
              }}
              aria-label="Toggle Sponsored Ad Banner"
              className={`touch-manipulation w-12 h-7 rounded-full relative transition-[background-color,border-color] duration-150 cursor-pointer shrink-0 border ${
                sponsoredBanner.enabled
                  ? 'bg-emerald-500/85 border-emerald-300/60'
                  : 'bg-white/10 border-white/15'
              }`}
            >
              <span
                className={`absolute top-1 left-1 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform duration-150 ${
                  sponsoredBanner.enabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenAdsStudio && (
              <button
                type="button"
                onClick={onOpenAdsStudio}
                className="iphone-glass-btn-amber touch-manipulation min-h-[38px] px-3.5 py-2 rounded-xl text-[11px] font-bold text-amber-200 cursor-pointer"
              >
                Add / Edit Ads
              </button>
            )}
            <button
              type="button"
              disabled={bannerBusy}
              onClick={async () => {
                setBannerBusy(true);
                try {
                  const { syncedRemote } = await deleteSponsoredBanner();
                  onShowToast?.(
                    syncedRemote
                      ? 'Sponsored Ad Banner deleted & hidden.'
                      : 'Sponsored Ad Banner deleted & hidden.'
                  );
                } catch (err: unknown) {
                  onShowToast?.(
                    err instanceof Error ? err.message : 'Failed to delete Sponsored Banner.'
                  );
                } finally {
                  setBannerBusy(false);
                }
              }}
              className="iphone-glass-btn-danger touch-manipulation min-h-[38px] px-3.5 py-2 rounded-xl text-[11px] font-bold text-rose-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete
            </button>
          </div>
        </div>

        {/* Official Telegram Banner Quick Control */}
        <div className="iphone-glass-surface rounded-2xl border border-cyan-500/25 p-4 flex flex-col justify-between gap-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <Send className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span className="text-xs sm:text-[13px] font-black text-cyan-300">Official Telegram Banner</span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase border ${
                    telegramBanner.enabled
                      ? 'bg-emerald-500/20 border-emerald-400/35 text-emerald-300'
                      : 'bg-white/5 border-white/10 text-neutral-400'
                  }`}
                >
                  {telegramBanner.enabled ? 'ON' : 'OFF'}
                </span>
              </div>
              <p className="text-[11px] text-neutral-300/85 truncate mt-1">
                {telegramBanner.enabled
                  ? telegramBanner.message || 'Active on Home — Join Official Telegram'
                  : telegramBanner.message || 'OFF — hidden on Home'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={telegramBanner.enabled}
              disabled={bannerBusy}
              onClick={async () => {
                setBannerBusy(true);
                try {
                  const next = !telegramBanner.enabled;
                  const { syncedRemote } = await saveTelegramBanner(
                    { ...telegramBanner, enabled: next },
                    cmsConfig
                  );
                  onShowToast?.(
                    next
                      ? syncedRemote
                        ? 'Official Telegram Banner turned ON & live on Home (Synced to Firestore)!'
                        : 'Official Telegram Banner turned ON & live on Home!'
                      : 'Official Telegram Banner turned OFF (hidden on Home).'
                  );
                } catch (err: unknown) {
                  onShowToast?.(
                    err instanceof Error ? err.message : 'Failed to update Telegram Banner.'
                  );
                } finally {
                  setBannerBusy(false);
                }
              }}
              aria-label="Toggle Official Telegram Banner"
              className={`touch-manipulation w-12 h-7 rounded-full relative transition-[background-color,border-color] duration-150 cursor-pointer shrink-0 border ${
                telegramBanner.enabled
                  ? 'bg-emerald-500/85 border-emerald-300/60'
                  : 'bg-white/10 border-white/15'
              }`}
            >
              <span
                className={`absolute top-1 left-1 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform duration-150 ${
                  telegramBanner.enabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenTelegramEditor && (
              <button
                type="button"
                onClick={onOpenTelegramEditor}
                className="iphone-glass-btn-cyan touch-manipulation min-h-[38px] px-3.5 py-2 rounded-xl text-[11px] font-bold text-cyan-200 cursor-pointer"
              >
                Add / Edit Telegram
              </button>
            )}
            <button
              type="button"
              disabled={bannerBusy}
              onClick={async () => {
                setBannerBusy(true);
                try {
                  const { syncedRemote } = await deleteTelegramBanner(cmsConfig);
                  onShowToast?.(
                    syncedRemote
                      ? 'Official Telegram Banner deleted & hidden.'
                      : 'Official Telegram Banner deleted & hidden.'
                  );
                } catch (err: unknown) {
                  onShowToast?.(
                    err instanceof Error ? err.message : 'Failed to delete Telegram Banner.'
                  );
                } finally {
                  setBannerBusy(false);
                }
              }}
              className="iphone-glass-btn-danger touch-manipulation min-h-[38px] px-3.5 py-2 rounded-xl text-[11px] font-bold text-rose-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default HomeBannersControlCard;
