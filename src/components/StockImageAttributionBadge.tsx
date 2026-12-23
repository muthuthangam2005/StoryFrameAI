import React from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import type { StockImageAttribution } from '../types/storyframe';
import { isPixabayCacheExpired, isSafeExternalHref } from '../lib/stockImageClient';

interface StockImageAttributionBadgeProps {
  attribution?: StockImageAttribution;
  compact?: boolean;
  onRefreshSearch?: () => void;
}

export function StockImageAttributionBadge({
  attribution,
  compact = false,
  onRefreshSearch,
}: StockImageAttributionBadgeProps) {
  if (!attribution) return null;

  const expired = isPixabayCacheExpired(attribution);
  const photographerHref = isSafeExternalHref(attribution.photographerUrl)
    ? attribution.photographerUrl
    : undefined;
  const sourceHref = isSafeExternalHref(attribution.pageUrl)
    ? attribution.pageUrl
    : isSafeExternalHref(attribution.sourceUrl)
      ? attribution.sourceUrl
      : undefined;

  return (
    <div
      className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-slate-500 dark:text-slate-400 ${
        compact ? 'text-[10px] leading-tight' : 'text-[11px] leading-snug'
      }`}
    >
      <span>
        {attribution.provider === 'unsplash' ? 'Photo by ' : 'By '}
        {photographerHref ? (
          <a
            href={photographerHref}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-slate-400/60 hover:text-indigo-600 dark:hover:text-indigo-400 font-medium"
          >
            {attribution.photographer}
          </a>
        ) : (
          <span className="font-medium">{attribution.photographer}</span>
        )}{' '}
        on{' '}
        {sourceHref ? (
          <a
            href={sourceHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 underline decoration-slate-400/60 hover:text-indigo-600 dark:hover:text-indigo-400 font-medium"
          >
            {attribution.sourceName}
            <ExternalLink className="w-2.5 h-2.5" />
          </a>
        ) : (
          <span className="font-medium">{attribution.sourceName}</span>
        )}
      </span>
      {expired && (
        <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
          · cached &gt;24h
          {onRefreshSearch && (
            <button
              type="button"
              onClick={onRefreshSearch}
              className="inline-flex items-center gap-0.5 underline font-medium hover:text-amber-700 dark:hover:text-amber-300"
            >
              <RefreshCw className="w-2.5 h-2.5" />
              Refresh
            </button>
          )}
        </span>
      )}
    </div>
  );
}
