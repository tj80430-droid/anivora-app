import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';

export function chunkList<T>(items: readonly T[], chunkSize: number): T[][] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

export function useWindowedList<T>(
  items: T[],
  pageSize = 24,
  resetKey?: string | number
) {
  const scopeKey = `${resetKey ?? ''}::${pageSize}`;
  const [visibleState, setVisibleState] = useState<{ key: string; count: number }>(() => ({
    key: scopeKey,
    count: pageSize,
  }));
  const visibleCount = visibleState.key === scopeKey ? visibleState.count : pageSize;
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadingPendingRef = useRef(false);

  const totalCount = items.length;
  const clampedCount = Math.min(visibleCount, totalCount);
  const totalCountRef = useRef(totalCount);
  const pageSizeRef = useRef(pageSize);
  const scopeKeyRef = useRef(scopeKey);
  totalCountRef.current = totalCount;
  pageSizeRef.current = pageSize;
  scopeKeyRef.current = scopeKey;

  const visibleItems = useMemo(
    () => items.slice(0, clampedCount),
    [items, clampedCount]
  );

  const hasMore = clampedCount < totalCount;

  const loadMore = useCallback(() => {
    startTransition(() => {
      const activeKey = scopeKeyRef.current;
      const step = pageSizeRef.current;
      setVisibleState((prev) => {
        const base = prev.key === activeKey ? prev.count : step;
        const next = Math.min(totalCountRef.current, base + step);
        if (prev.key === activeKey && prev.count === next) return prev;
        return { key: activeKey, count: next };
      });
    });
  }, []);

  const reset = useCallback(() => {
    setVisibleState({ key: scopeKeyRef.current, count: pageSizeRef.current });
  }, []);

  useEffect(() => {
    loadingPendingRef.current = false;
  }, [clampedCount, scopeKey]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore) return;

    const triggerLoadMore = () => {
      if (loadingPendingRef.current) return;
      loadingPendingRef.current = true;
      startTransition(() => {
        const activeKey = scopeKeyRef.current;
        const step = pageSizeRef.current;
        setVisibleState((prev) => {
          const base = prev.key === activeKey ? prev.count : step;
          const next = Math.min(totalCountRef.current, base + step);
          if (prev.key === activeKey && prev.count === next) return prev;
          return { key: activeKey, count: next };
        });
      });
    };

    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            triggerLoadMore();
          }
        },
        { rootMargin: '750px 0px' }
      );
      observer.observe(el);

      let postRevealRafId: number | null = null;
      const postRevealTimer = window.setTimeout(() => {
        postRevealRafId = window.requestAnimationFrame(() => {
          postRevealRafId = null;
          const node = sentinelRef.current;
          if (!node || !node.isConnected || loadingPendingRef.current) return;
          const rect = node.getBoundingClientRect();
          if (rect.top <= window.innerHeight + 750) {
            triggerLoadMore();
          }
        });
      }, 160);

      return () => {
        observer.disconnect();
        window.clearTimeout(postRevealTimer);
        if (postRevealRafId !== null) window.cancelAnimationFrame(postRevealRafId);
      };
    }

    let throttleTimer: number | null = null;
    const handleScrollCheck = () => {
      if (throttleTimer !== null) return;
      throttleTimer = window.setTimeout(() => {
        throttleTimer = null;
        const node = sentinelRef.current;
        if (!node) return;
        const rect = node.getBoundingClientRect();
        if (rect.top <= window.innerHeight + 750) {
          triggerLoadMore();
        }
      }, 180);
    };

    window.addEventListener('scroll', handleScrollCheck, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScrollCheck);
      if (throttleTimer !== null) window.clearTimeout(throttleTimer);
    };
  }, [hasMore, clampedCount]);

  return {
    visibleItems,
    visibleCount: clampedCount,
    totalCount,
    hasMore,
    loadMore,
    reset,
    sentinelRef,
  };
}

export function usePaginatedList<T>(
  items: T[],
  pageSize = 30,
  resetKey?: string | number
) {
  const scopeKey = `${resetKey ?? ''}::${pageSize}`;
  const [pageState, setPageState] = useState<{ key: string; page: number }>(() => ({
    key: scopeKey,
    page: 1,
  }));
  const page = pageState.key === scopeKey ? pageState.page : 1;

  const setPage = useCallback(
    (next: number | ((prev: number) => number)) => {
      setPageState((prev) => {
        const current = prev.key === scopeKey ? prev.page : 1;
        const resolved = typeof next === 'function' ? next(current) : next;
        return { key: scopeKey, page: resolved };
      });
    },
    [scopeKey]
  );

  const safePageSize = Math.max(1, Math.floor(Number(pageSize) || 30));
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIndex = totalItems === 0 ? 0 : (safePage - 1) * safePageSize + 1;
  const endIndex = totalItems === 0 ? 0 : Math.min(totalItems, safePage * safePageSize);

  const pageItems = useMemo(() => {
    const start = (safePage - 1) * safePageSize;
    return items.slice(start, start + safePageSize);
  }, [items, safePage, safePageSize]);

  return {
    page: safePage,
    currentPage: safePage,
    setPage,
    goToPage: setPage,
    totalPages,
    totalItems,
    pageSize: safePageSize,
    startIndex,
    endIndex,
    pageItems,
  };
}
