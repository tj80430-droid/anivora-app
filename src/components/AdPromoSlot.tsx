import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Megaphone, Send, Sparkles } from 'lucide-react';
import {
  OFFICIAL_TELEGRAM_LINK,
  openExternalAdTab,
  useCmsSiteConfig,
} from '../services/cmsConfigService';
import {
  DEFAULT_TELEGRAM_BANNER_BADGE,
  DEFAULT_TELEGRAM_BANNER_CTA,
  DEFAULT_TELEGRAM_BANNER_MESSAGE,
  normalizeTelegramUrl,
  TelegramBannerConfig,
  useSponsoredBannerState,
  useTelegramBannerState,
} from '../services/homeBannersService';

interface PromoTickerBarProps {
  previewBanner?: TelegramBannerConfig;
}

export const PromoTickerBar: React.FC<PromoTickerBarProps> = React.memo(({ previewBanner }) => {
  const { banner: liveBanner, isLoading } = useTelegramBannerState();
  const activeBanner = previewBanner || liveBanner;

  if (!previewBanner && isLoading && !activeBanner.enabled) {
    return null;
  }

  if (!activeBanner.enabled) {
    return null;
  }

  const resolvedBadge = activeBanner.badgeText.trim() || DEFAULT_TELEGRAM_BANNER_BADGE;
  const resolvedMessage = activeBanner.message.trim() || DEFAULT_TELEGRAM_BANNER_MESSAGE;
  const resolvedCta = activeBanner.ctaLabel.trim() || DEFAULT_TELEGRAM_BANNER_CTA;
  const href = normalizeTelegramUrl(activeBanner.linkUrl, OFFICIAL_TELEGRAM_LINK);

  const content = (
    <div className="relative w-full rounded-[14.5px] telegram-neon-surface px-3.5 py-3 flex items-center justify-between gap-2.5 overflow-hidden">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 w-1/3 telegram-neon-shine"
      />

      <div className="relative z-10 flex items-center gap-2.5 min-w-0">
        <span className="relative px-2.5 py-1 rounded-lg text-[9.5px] font-black uppercase tracking-wider shrink-0 flex items-center gap-1.5 text-white bg-gradient-to-r from-[#0088cc] via-[#06b6d4] to-[#8b5cf6] border border-white/25">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-300 absolute -top-0.5 -right-0.5" />
          <Send className="w-3 h-3 fill-white/20" />
          <span>{resolvedBadge}</span>
        </span>
        <p className="text-[11.5px] font-semibold text-white/95 truncate group-hover:text-white">
          {resolvedMessage}
        </p>
      </div>

      {href && (
        <span className="relative z-10 px-3 py-1.5 rounded-xl bg-gradient-to-r from-cyan-500/30 to-purple-500/30 border border-cyan-300/40 text-[10.5px] font-black text-cyan-200 group-hover:text-white shrink-0 flex items-center gap-1 whitespace-nowrap transition-colors">
          <span>{resolvedCta}</span>
          <ExternalLink className="w-3 h-3" />
        </span>
      )}
    </div>
  );

  if (!href) {
    return (
      <div className="group relative block w-full rounded-2xl p-[1.5px] telegram-neon-frame">
        {content}
      </div>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="group relative block w-full rounded-2xl p-[1.5px] telegram-neon-frame transition-transform duration-150 active:scale-[0.985]"
    >
      {content}
    </a>
  );
});
PromoTickerBar.displayName = 'PromoTickerBar';

interface AdPromoSlotProps {
  slot: 'home' | 'hub';
}

interface ResolvedSponsorCard {
  id: string;
  label: string;
  title: string;
  description: string;
  imageUrl: string;
  linkUrl: string;
  htmlCode: string;
}

// Ad scripts run inside their own iframe, so floating ads stay inside this box instead of
// covering other screens. allow-same-origin is needed for the banner to load.
const buildAdDocument = (htmlCode: string) => `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank">
<style>:root{color-scheme:dark}html,body{margin:0;padding:0;background:transparent;overflow:hidden}
#ad{display:flex;flex-direction:column;align-items:center;line-height:0}</style></head><body><div id="ad">${htmlCode}</div>
<script>
(function () {
  var box = document.getElementById('ad');
  function fit() {
    parent.postMessage({ anivoraAdHeight: box.offsetHeight }, '*');
  }
  new MutationObserver(fit).observe(box, { childList: true, subtree: true });
  box.addEventListener('load', fit, true);
  [300, 1200, 3000].forEach(function (ms) { setTimeout(fit, ms); });
})();
</script></body></html>`;

const HtmlSnippetBlock: React.FC<{ htmlCode: string }> = React.memo(({ htmlCode }) => {
  const scriptContainerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(50);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const next = Number(event.data?.anivoraAdHeight);
      if (next > 0 && next <= 600) setHeight(next);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Android APK blocks external pop-ups, so tell the native side that the next
  // navigation comes from a real tap on this ad and may open in the browser.
  useEffect(() => {
    const container = scriptContainerRef.current;
    if (!container) return;
    const native = (window as Window & { AniVoraNative?: { armAdClick?: () => void } })
      .AniVoraNative;

    const arm = () => {
      try {
        native?.armAdClick?.();
      } catch {
        // older APK without this bridge method
      }
    };

    const openFromTap = (event: Event) => {
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as
        | HTMLAnchorElement
        | null
        | undefined;
      if (event.defaultPrevented || !anchor || !/^https?:\/\//i.test(anchor.href)) return;
      event.preventDefault();
      arm();
      openExternalAdTab(anchor.href);
    };

    // Taps inside the ad iframe never reach this container, so listen inside the
    // iframe itself (and any same-origin iframes the ad script creates).
    const hooked = new Set<Document>();
    const hook = (frame: HTMLIFrameElement) => {
      let doc: Document | null = null;
      try {
        doc = frame.contentDocument;
      } catch {
        return; // cross-origin ad frame: handled by the focus check below
      }
      if (!doc) return;
      if (!hooked.has(doc)) {
        hooked.add(doc);
        doc.addEventListener('touchstart', arm, { capture: true, passive: true });
        doc.addEventListener('pointerdown', arm, true);
        doc.addEventListener('click', openFromTap);
      }
      doc.querySelectorAll('iframe').forEach(hook);
    };

    // A cross-origin ad frame only reveals a tap by taking focus.
    let lastFocused: Element | null = null;
    let refocusTimer = 0;
    const watch = window.setInterval(() => {
      const frame = iframeRef.current;
      if (!frame) return;
      hook(frame);
      const active = document.activeElement;
      if (active === frame && lastFocused !== frame) {
        arm();
        refocusTimer = window.setTimeout(() => {
          frame.blur();
          window.focus();
        }, 600);
      }
      lastFocused = active;
    }, 100);

    container.addEventListener('pointerdown', arm, true);
    return () => {
      window.clearInterval(watch);
      window.clearTimeout(refocusTimer);
      container.removeEventListener('pointerdown', arm, true);
      hooked.forEach((doc) => {
        doc.removeEventListener('touchstart', arm, true);
        doc.removeEventListener('pointerdown', arm, true);
        doc.removeEventListener('click', openFromTap);
      });
    };
  }, [htmlCode]);

  if (!htmlCode.trim()) return null;

  return (
    <div ref={scriptContainerRef} className="w-full overflow-hidden rounded-xl leading-[0]">
      <iframe
        ref={iframeRef}
        title="Advertisement"
        srcDoc={buildAdDocument(htmlCode.trim())}
        scrolling="no"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        style={{ border: 0, width: '100%', height, colorScheme: 'dark' }}
      />
    </div>
  );
});
HtmlSnippetBlock.displayName = 'HtmlSnippetBlock';

export const AdPromoSlot: React.FC<AdPromoSlotProps> = React.memo(({ slot }) => {
  const cmsConfig = useCmsSiteConfig();
  const { banner, ads, isLoading } = useSponsoredBannerState();

  const activeItems = useMemo<ResolvedSponsorCard[]>(() => {
    const list: ResolvedSponsorCard[] = [];

    // 1. Primary Sponsored Banner document (app_config/sponsored_banner) for Home slot
    if (!isLoading && slot === 'home' && banner.enabled) {
      const hasVisual = Boolean(banner.title.trim() || banner.imageUrl.trim());
      const hasHtml = Boolean(banner.htmlCode.trim());
      if (hasVisual || hasHtml) {
        list.push({
          id: 'primary-sponsored-banner',
          label: banner.label || 'SPONSORED',
          title: banner.title.trim(),
          description: banner.description.trim(),
          imageUrl: banner.imageUrl.trim(),
          linkUrl: banner.linkUrl.trim(),
          htmlCode: banner.htmlCode.trim(),
        });
      }
    }

    // 2. Live TV Hub Sponsor Slot (monetization.hubBannerEnabled)
    if (slot === 'hub' && cmsConfig.monetization.hubBannerEnabled) {
      const hubTitle = String(cmsConfig.monetization.hubBannerTitle || '').trim();
      const hubImg = String(cmsConfig.monetization.hubBannerImageUrl || '').trim();
      const hubLink = String(cmsConfig.monetization.hubBannerLinkUrl || '').trim();
      const hubHtml = String(cmsConfig.monetization.hubAdScriptHtml || '').trim();
      if (hubTitle || hubImg || hubHtml) {
        list.push({
          id: 'hub-sponsor-slot',
          label: 'SPONSORED',
          title: hubTitle,
          description: '',
          imageUrl: hubImg,
          linkUrl: hubLink,
          htmlCode: hubHtml,
        });
      }
    }

    // 3. Additional active ads managed in Firestore `ads` collection for this slot
    if (!isLoading) {
      for (const ad of ads) {
        if (!ad.enabled || ad.slot !== slot) continue;
        const hasVisual = Boolean(ad.title.trim() || ad.imageUrl.trim());
        const hasHtml = Boolean((ad.htmlCode || '').trim());
        if (!hasVisual && !hasHtml) continue;
        list.push({
          id: ad.id,
          label: ad.label || 'SPONSORED',
          title: ad.title.trim(),
          description: ad.description.trim(),
          imageUrl: ad.imageUrl.trim(),
          linkUrl: ad.linkUrl.trim(),
          htmlCode: (ad.htmlCode || '').trim(),
        });
      }
    }

    return list;
  }, [
    isLoading,
    slot,
    banner,
    ads,
    cmsConfig.monetization.hubBannerEnabled,
    cmsConfig.monetization.hubBannerTitle,
    cmsConfig.monetization.hubBannerImageUrl,
    cmsConfig.monetization.hubBannerLinkUrl,
    cmsConfig.monetization.hubAdScriptHtml,
  ]);

  if (activeItems.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2.5 w-full">
      {activeItems.map((item) => {
        const hasVisualBanner = Boolean(item.title || item.imageUrl);
        const cardInner = item.imageUrl ? (
          <div className="relative w-full h-24 sm:h-28 overflow-hidden bg-[#16161f]">
            <img
              src={item.imageUrl}
              alt={item.title || 'Sponsored'}
              className="w-full h-full object-cover group-hover:scale-[1.02] transition duration-300"
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.style.opacity = '0';
              }}
            />
            <div className="absolute inset-0 bg-gradient-to-r from-black/85 via-black/45 to-transparent" />
            <div className="absolute inset-0 p-3 flex flex-col justify-between">
              <span className="self-start px-2 py-0.5 rounded bg-amber-500/90 text-black text-[8.5px] font-black uppercase tracking-wider">
                {item.label}
              </span>
              {(item.title || item.description) && (
                <div>
                  {item.title && (
                    <p className="text-xs font-black text-white line-clamp-1">{item.title}</p>
                  )}
                  {item.description && (
                    <p className="text-[10px] text-neutral-300 line-clamp-1">{item.description}</p>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                <Megaphone className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[8px] font-black uppercase tracking-wider">
                    {item.label}
                  </span>
                  <Sparkles className="w-3 h-3 text-amber-400" />
                </div>
                {item.title && (
                  <p className="text-xs font-bold text-white truncate mt-0.5">{item.title}</p>
                )}
                {item.description && (
                  <p className="text-[10px] text-neutral-400 truncate">{item.description}</p>
                )}
              </div>
            </div>
            {item.linkUrl && <ExternalLink className="w-4 h-4 text-amber-400 shrink-0" />}
          </div>
        );

        return (
          <React.Fragment key={item.id}>
            {hasVisualBanner &&
              (item.linkUrl ? (
                <a
                  href={item.linkUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    e.preventDefault();
                    openExternalAdTab(item.linkUrl);
                  }}
                  className="block w-full rounded-2xl overflow-hidden bg-[#121218] border border-amber-500/25 hover:border-amber-400/50 transition shadow-lg group"
                >
                  {cardInner}
                </a>
              ) : (
                <div className="block w-full rounded-2xl overflow-hidden bg-[#121218] border border-amber-500/25 shadow-lg">
                  {cardInner}
                </div>
              ))}
            {item.htmlCode && <HtmlSnippetBlock htmlCode={item.htmlCode} />}
          </React.Fragment>
        );
      })}
    </div>
  );
});
AdPromoSlot.displayName = 'AdPromoSlot';
