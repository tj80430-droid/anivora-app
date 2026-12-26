import { useEffect, useState } from 'react';
import { doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { LiveChannel } from '../types';

export interface DeadChannelsRegistry {
  channelIds: string[];
  streamUrls: string[];
  updatedAt: number;
}

const DEAD_CHANNELS_DOC_REF = () => doc(db, 'app_config', 'dead_channels');
const LOCAL_CACHE_KEY = 'anivora_dead_channels_v1';

const normalizeUrlKey = (url: string | undefined | null): string => {
  const raw = String(url || '').trim().toLowerCase();
  if (!raw) return '';
  return raw.replace(/\/+$/, '');
};

const normalizeIdKey = (id: string | undefined | null): string =>
  String(id || '').trim();

let memoryRegistry: DeadChannelsRegistry = {
  channelIds: [],
  streamUrls: [],
  updatedAt: 0,
};

let initialized = false;
const listeners = new Set<(reg: DeadChannelsRegistry) => void>();

function loadLocalCache(): DeadChannelsRegistry {
  try {
    const raw = localStorage.getItem(LOCAL_CACHE_KEY);
    if (!raw) return { channelIds: [], streamUrls: [], updatedAt: 0 };
    const parsed = JSON.parse(raw) as Partial<DeadChannelsRegistry>;
    return {
      channelIds: Array.isArray(parsed.channelIds)
        ? parsed.channelIds.map(normalizeIdKey).filter(Boolean)
        : [],
      streamUrls: Array.isArray(parsed.streamUrls)
        ? parsed.streamUrls.map(normalizeUrlKey).filter(Boolean)
        : [],
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return { channelIds: [], streamUrls: [], updatedAt: 0 };
  }
}

function saveLocalCache(reg: DeadChannelsRegistry) {
  try {
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(reg));
  } catch {
    // ignore storage quota errors
  }
}

function emitUpdate(next: DeadChannelsRegistry) {
  memoryRegistry = next;
  saveLocalCache(next);
  listeners.forEach((cb) => {
    try {
      cb(memoryRegistry);
    } catch {
      // ignore subscriber errors
    }
  });
}

function ensureSubscribed() {
  if (initialized) return;
  initialized = true;
  memoryRegistry = loadLocalCache();

  try {
    onSnapshot(
      DEAD_CHANNELS_DOC_REF(),
      (snap) => {
        if (!snap.exists()) {
          emitUpdate({ channelIds: [], streamUrls: [], updatedAt: Date.now() });
          return;
        }
        const data = snap.data() as Partial<DeadChannelsRegistry>;
        const ids = Array.isArray(data.channelIds)
          ? Array.from(new Set(data.channelIds.map(normalizeIdKey).filter(Boolean)))
          : [];
        const urls = Array.isArray(data.streamUrls)
          ? Array.from(new Set(data.streamUrls.map(normalizeUrlKey).filter(Boolean)))
          : [];
        emitUpdate({
          channelIds: ids,
          streamUrls: urls,
          updatedAt: Number(data.updatedAt) || Date.now(),
        });
      },
      () => {
        // Non-blocking snapshot fallback: keep local memory registry
      }
    );
  } catch {
    // ignore init errors
  }
}

export function getDeadChannelsSnapshot(): DeadChannelsRegistry {
  ensureSubscribed();
  return memoryRegistry;
}

export function isChannelMarkedDead(
  channel: Pick<LiveChannel, 'id' | 'streamUrl'> | { id?: string; streamUrl?: string },
  registry: DeadChannelsRegistry = getDeadChannelsSnapshot()
): boolean {
  const idKey = normalizeIdKey(channel.id);
  const urlKey = normalizeUrlKey(channel.streamUrl);
  if (idKey && registry.channelIds.includes(idKey)) return true;
  if (urlKey && registry.streamUrls.includes(urlKey)) return true;
  return false;
}

export function useDeadChannels(): DeadChannelsRegistry {
  const [registry, setRegistry] = useState<DeadChannelsRegistry>(() => getDeadChannelsSnapshot());

  useEffect(() => {
    ensureSubscribed();
    setRegistry(memoryRegistry);
    const handler = (next: DeadChannelsRegistry) => setRegistry(next);
    listeners.add(handler);
    return () => {
      listeners.delete(handler);
    };
  }, []);

  return registry;
}

export async function reportDeadChannel(
  channel: Pick<LiveChannel, 'id' | 'streamUrl'>
): Promise<boolean> {
  return reportDeadChannelsBatch([channel]);
}

export async function reportDeadChannelsBatch(
  channels: Array<Pick<LiveChannel, 'id' | 'streamUrl'>>
): Promise<boolean> {
  ensureSubscribed();
  if (!channels.length) return false;

  const nextIds = new Set(memoryRegistry.channelIds);
  const nextUrls = new Set(memoryRegistry.streamUrls);
  let changed = false;

  for (const ch of channels) {
    const idKey = normalizeIdKey(ch.id);
    const urlKey = normalizeUrlKey(ch.streamUrl);
    if (idKey && !nextIds.has(idKey)) {
      nextIds.add(idKey);
      changed = true;
    }
    if (urlKey && !nextUrls.has(urlKey)) {
      nextUrls.add(urlKey);
      changed = true;
    }
  }

  if (!changed) return false;

  const updatedLocal: DeadChannelsRegistry = {
    channelIds: Array.from(nextIds).slice(-6000),
    streamUrls: Array.from(nextUrls).slice(-6000),
    updatedAt: Date.now(),
  };
  emitUpdate(updatedLocal);

  try {
    const snap = await getDoc(DEAD_CHANNELS_DOC_REF());
    const remoteData = snap.exists() ? (snap.data() as Partial<DeadChannelsRegistry>) : {};
    const mergedIds = new Set<string>(
      Array.isArray(remoteData.channelIds)
        ? remoteData.channelIds.map(normalizeIdKey).filter(Boolean)
        : []
    );
    const mergedUrls = new Set<string>(
      Array.isArray(remoteData.streamUrls)
        ? remoteData.streamUrls.map(normalizeUrlKey).filter(Boolean)
        : []
    );
    for (const ch of channels) {
      const idKey = normalizeIdKey(ch.id);
      const urlKey = normalizeUrlKey(ch.streamUrl);
      if (idKey) mergedIds.add(idKey);
      if (urlKey) mergedUrls.add(urlKey);
    }

    const payload: DeadChannelsRegistry = {
      channelIds: Array.from(mergedIds).slice(-6000),
      streamUrls: Array.from(mergedUrls).slice(-6000),
      updatedAt: Date.now(),
    };
    await setDoc(DEAD_CHANNELS_DOC_REF(), payload, { merge: true });
    emitUpdate(payload);
    return true;
  } catch {
    return false;
  }
}

export async function restoreDeadChannel(
  channel: Pick<LiveChannel, 'id' | 'streamUrl'>
): Promise<boolean> {
  ensureSubscribed();
  const idKey = normalizeIdKey(channel.id);
  const urlKey = normalizeUrlKey(channel.streamUrl);

  const nextIds = memoryRegistry.channelIds.filter((id) => id !== idKey);
  const nextUrls = memoryRegistry.streamUrls.filter((u) => u !== urlKey);
  const payload: DeadChannelsRegistry = {
    channelIds: nextIds,
    streamUrls: nextUrls,
    updatedAt: Date.now(),
  };
  emitUpdate(payload);

  try {
    await setDoc(DEAD_CHANNELS_DOC_REF(), payload, { merge: true });
    return true;
  } catch {
    return false;
  }
}

export async function clearAllDeadChannels(): Promise<boolean> {
  ensureSubscribed();
  const payload: DeadChannelsRegistry = {
    channelIds: [],
    streamUrls: [],
    updatedAt: Date.now(),
  };
  emitUpdate(payload);
  try {
    await setDoc(DEAD_CHANNELS_DOC_REF(), payload);
    return true;
  } catch {
    return false;
  }
}
