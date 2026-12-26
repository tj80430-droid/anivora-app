import React, { useEffect, useState } from 'react';
import { doc, onSnapshot, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';

type Ad = { enabled: boolean; link: string; image: string; text: string };
const EMPTY: Ad = { enabled: false, link: '', image: '', text: 'Sponsored offer' };
const adRef = () => doc(db, 'app_settings', 'ad_banner');
const isHttps = (v: string) => /^https:\/\/\S+$/i.test(v);

export function AdBanner() {
  const [ad, setAd] = useState<Ad>(EMPTY);
  useEffect(() => onSnapshot(adRef(), (s) => setAd({ ...EMPTY, ...s.data() }), () => {}), []);
  if (!ad.enabled || !isHttps(ad.link)) return null;
  const open = () => {
    const native = (window as any).AniVoraNative;
    if (native?.openExternalUrl) native.openExternalUrl(ad.link);
    else window.open(ad.link, '_blank', 'noopener,noreferrer');
  };
  return (
    <button type="button" onClick={open} aria-label="Advertisement"
      className="relative mx-auto my-3 flex w-full max-w-[360px] h-[56px] items-center overflow-hidden rounded-xl bg-emerald-700 text-white">
      {isHttps(ad.image) ? (
        <img src={ad.image} alt={ad.text} loading="lazy" className="h-full w-full object-cover" />
      ) : (
        <>
          <span className="flex-1 truncate px-4 text-left text-sm font-bold">{ad.text}</span>
          <span className="mr-2 rounded-md bg-blue-800 px-3 py-2 text-xs font-bold">SEE MORE</span>
        </>
      )}
      <span className="absolute left-0 top-0 rounded-br-md bg-black/70 px-1 text-[9px] font-bold">AD</span>
    </button>
  );
}

export function AdBannerAdmin() {
  const [ad, setAd] = useState<Ad>(EMPTY);
  const [msg, setMsg] = useState('');
  const [ready, setReady] = useState(false);
  useEffect(() => {
    getDoc(adRef())
      .then((s) => { setAd({ ...EMPTY, ...s.data() }); setReady(true); })
      .catch(() => setMsg('Could not load settings'));
  }, []);
  const save = async () => {
    if (ad.enabled && !isHttps(ad.link)) return setMsg('Link must start with https://');
    setMsg('Saving...');
    try { await setDoc(adRef(), ad); setMsg('Saved'); } catch { setMsg('Save failed'); }
  };
  const field = (key: 'link' | 'image' | 'text', label: string) => (
    <label className="block text-xs text-zinc-400">
      {label}
      <input value={ad[key]} onChange={(e) => setAd({ ...ad, [key]: e.target.value.trim() === '' ? '' : e.target.value })}
        className="mt-1 w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white" />
    </label>
  );
  return (
    <div className="mb-4 space-y-3 rounded-2xl border border-white/10 bg-white/5 p-4">
      <label className="flex items-center justify-between text-sm font-bold text-white">
        Ad Banner ON / OFF
        <input type="checkbox" className="h-5 w-5" checked={ad.enabled}
          onChange={(e) => setAd({ ...ad, enabled: e.target.checked })} />
      </label>
      {field('link', 'Ad link')}
      {field('text', 'Banner text')}
      {field('image', 'Banner image link (optional)')}
      <button type="button" disabled={!ready} onClick={save}
        className="w-full rounded-lg bg-red-600 py-2 text-sm font-bold text-white disabled:opacity-50">Save</button>
      {msg && <p className="text-xs text-zinc-300">{msg}</p>}
    </div>
  );
}
