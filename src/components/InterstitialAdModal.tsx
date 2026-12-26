import React, { useEffect, useRef } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Episode } from '../types';

interface InterstitialAdModalProps {
  episode: Episode;
  title?: string;
  sponsorUrl?: string;
  onAdFinished: () => void;
  onCancel?: () => void;
}

export const InterstitialAdModal: React.FC<InterstitialAdModalProps> = ({
  onAdFinished,
}) => {
  const finishedRef = useRef<boolean>(false);
  const openedAtRef = useRef<number>(Date.now());
  const leftAppRef = useRef<boolean>(false);
  const onAdFinishedRef = useRef(onAdFinished);
  onAdFinishedRef.current = onAdFinished;

  const completeAndPlay = () => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onAdFinishedRef.current();
  };

  // Auto-play immediately when returning from the external ad tab/browser
  useEffect(() => {
    const handleReturned = () => {
      if (finishedRef.current) return;
      const elapsed = Date.now() - openedAtRef.current;
      if (leftAppRef.current || elapsed >= 450) {
        completeAndPlay();
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        leftAppRef.current = true;
      } else if (document.visibilityState === 'visible') {
        handleReturned();
      }
    };

    const handleWindowBlur = () => {
      leftAppRef.current = true;
    };

    const handleWindowFocus = () => {
      handleReturned();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('focus', handleWindowFocus);

    let appStateHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (!isActive) {
          leftAppRef.current = true;
        } else {
          handleReturned();
        }
      })
        .then((handle) => {
          appStateHandle = handle;
        })
        .catch(() => {});
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('focus', handleWindowFocus);
      if (appStateHandle) {
        void appStateHandle.remove().catch(() => {});
      }
    };
  }, []);

  // Fallback: if the sponsor tab never opened, continue to playback quickly.
  // While the user is still on the sponsor page, wait for them to come back.
  useEffect(() => {
    const fallback = window.setTimeout(() => {
      if (!leftAppRef.current) completeAndPlay();
    }, 1200);
    return () => window.clearTimeout(fallback);
  }, []);

  // No popup card: only a plain black screen behind the sponsor page.
  return <div className="fixed inset-0 z-[100015] bg-black" aria-hidden="true" />;
};
