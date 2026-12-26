import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationControlsProps {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  itemLabel?: string;
  showSinglePageSummary?: boolean;
}

export const PaginationControls: React.FC<PaginationControlsProps> = React.memo(
  ({
    page,
    totalPages,
    totalItems,
    pageSize,
    onPageChange,
    itemLabel = 'items',
    showSinglePageSummary = false,
  }) => {
    const safeTotalItems = Math.max(0, Math.floor(Number(totalItems) || 0));
    const safePageSize = Math.max(1, Math.floor(Number(pageSize) || 25));
    const computedTotalPages = Math.max(1, Math.ceil(safeTotalItems / safePageSize));
    const safeTotalPages = Math.max(
      1,
      Math.floor(Number(totalPages) || computedTotalPages)
    );
    const safePage = Math.min(
      safeTotalPages,
      Math.max(1, Math.floor(Number(page) || 1))
    );

    const hasMultiplePages = safeTotalItems > safePageSize || safeTotalPages > 1;
    if (!hasMultiplePages && (!showSinglePageSummary || safeTotalItems === 0)) {
      return null;
    }

    const startIdx = safeTotalItems === 0 ? 0 : (safePage - 1) * safePageSize + 1;
    const endIdx =
      safeTotalItems === 0 ? 0 : Math.min(safeTotalItems, safePage * safePageSize);

    return (
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-t border-white/10 text-xs">
        <span className="text-[11px] font-medium text-neutral-400 tabular-nums">
          Showing {startIdx}–{endIdx} of {safeTotalItems} {itemLabel}
        </span>
        {hasMultiplePages && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => onPageChange(Math.max(1, safePage - 1))}
              className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#141418] border border-white/10 text-neutral-200 hover:bg-white/10 disabled:opacity-40 disabled:pointer-events-none flex items-center gap-1 font-semibold transition cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Prev</span>
            </button>
            <span className="px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 text-[11px] font-bold text-white tabular-nums">
              {safePage} / {safeTotalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= safeTotalPages}
              onClick={() => onPageChange(Math.min(safeTotalPages, safePage + 1))}
              className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#141418] border border-white/10 text-neutral-200 hover:bg-white/10 disabled:opacity-40 disabled:pointer-events-none flex items-center gap-1 font-semibold transition cursor-pointer"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    );
  }
);

PaginationControls.displayName = 'PaginationControls';
