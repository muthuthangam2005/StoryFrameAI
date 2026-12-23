import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Crop,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  ImageCropAdjustModal,
  type AspectPreset,
  type CroppedImageResult,
} from './ImageCropAdjustModal';
import {
  fetchStockImageDataUrlClient,
  fetchStockStatus,
  isSafeExternalHref,
  searchStockImagesClient,
  toStockAttribution,
  trackUnsplashDownloadClient,
  type StockImageItem,
  type StockImageTypeFilter,
  type StockOrientationFilter,
  type StockProviderId,
  type StockStatusResponse,
} from '../lib/stockImageClient';
import type { StockImageAttribution } from '../types/storyframe';

export interface SelectedStockImagePayload {
  item: StockImageItem;
  attribution: StockImageAttribution;
  /** Hotlinked URL (Unsplash) or data URL if user cropped/adjusted */
  imageUrl: string;
  mimeType: string;
  cropped: boolean;
}

interface StockImageSearchPanelProps {
  initialQuery?: string;
  defaultOrientation?: StockOrientationFilter;
  defaultAspect?: AspectPreset;
  selectLabel?: string;
  onSelect: (payload: SelectedStockImagePayload) => void | Promise<void>;
  onRegenerateQuery?: () => string;
  compact?: boolean;
  autoSearchOnMount?: boolean;
}

function dataUrlToFile(dataUrl: string, mimeType: string, name: string): File {
  const parts = dataUrl.split(',');
  const bstr = atob(parts[1] || '');
  const bytes = new Uint8Array(bstr.length);
  for (let i = 0; i < bstr.length; i += 1) {
    bytes[i] = bstr.charCodeAt(i);
  }
  return new File([bytes], name, { type: mimeType });
}

export function StockImageSearchPanel({
  initialQuery = '',
  defaultOrientation = 'all',
  defaultAspect = 'original',
  selectLabel = 'Use Image',
  onSelect,
  onRegenerateQuery,
  compact = false,
  autoSearchOnMount = false,
}: StockImageSearchPanelProps) {
  const [status, setStatus] = useState<StockStatusResponse | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [provider, setProvider] = useState<'all' | StockProviderId>('all');
  const [imageType, setImageType] = useState<StockImageTypeFilter>('all');
  const [orientation, setOrientation] = useState<StockOrientationFilter>(defaultOrientation);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [category, setCategory] = useState('');
  const [colors, setColors] = useState('');

  const [results, setResults] = useState<StockImageItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [totalEstimated, setTotalEstimated] = useState(0);
  const [notices, setNotices] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  const [previewItem, setPreviewItem] = useState<StockImageItem | null>(null);
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [preparingCrop, setPreparingCrop] = useState(false);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [cropSourceItem, setCropSourceItem] = useState<StockImageItem | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchStockStatus(controller.signal)
      .then((res) => setStatus(res))
      .catch(() => {});
    return () => {
      controller.abort();
      abortRef.current?.abort();
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, []);

  const executeSearch = useCallback(
    async (opts: { q: string; targetPage: number; append: boolean }) => {
      const cleanQ = opts.q.trim();
      if (!cleanQ) {
        setResults([]);
        setHasMore(false);
        setTotalEstimated(0);
        setNotices([]);
        setError(null);
        setHasSearched(false);
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (opts.append) setLoadingMore(true);
      else setLoading(true);
      setError(null);

      try {
        const res = await searchStockImagesClient(
          {
            q: cleanQ,
            provider,
            type: imageType,
            orientation,
            category: category || undefined,
            colors: colors || undefined,
            page: opts.targetPage,
            perPage: 18,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;

        setHasSearched(true);
        setPage(res.page);
        setHasMore(res.hasMore);
        setTotalEstimated(res.totalEstimated);
        setNotices(res.notices || []);
        setResults((prev) => {
          if (!opts.append) return res.results;
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...res.results.filter((item) => !seen.has(item.id))];
        });
      } catch (err) {
        if (controller.signal.aborted) return;
        setHasSearched(true);
        setError(err instanceof Error ? err.message : 'Failed to search stock images.');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [provider, imageType, orientation, category, colors],
  );

  // Debounced search when filters or query change
  useEffect(() => {
    const clean = query.trim();
    if (!clean) return;
    if (!hasSearched && !autoSearchOnMount) return;
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      void executeSearch({ q: clean, targetPage: 1, append: false });
    }, 350);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [provider, imageType, orientation, category, colors, executeSearch]);

  useEffect(() => {
    if (autoSearchOnMount && initialQuery.trim()) {
      void executeSearch({ q: initialQuery.trim(), targetPage: 1, append: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    void executeSearch({ q: query, targetPage: 1, append: false });
  };

  const handleRegenerate = () => {
    if (!onRegenerateQuery) return;
    const nextQ = onRegenerateQuery();
    setQuery(nextQ);
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    void executeSearch({ q: nextQ, targetPage: 1, append: false });
  };

  const handleDirectSelect = async (item: StockImageItem) => {
    setSelectingId(item.id);
    setError(null);
    try {
      // Required Unsplash download-tracking call (server-side proxy)
      if (item.provider === 'unsplash' && item.downloadLocation) {
        void trackUnsplashDownloadClient(item.downloadLocation);
      }

      // Preserve Unsplash hotlink directly per API guidelines; Pixabay also returns HTTPS URL with 24h cache metadata
      const attribution = toStockAttribution(item);
      await onSelect({
        item,
        attribution,
        imageUrl: item.previewUrl,
        mimeType: 'image/jpeg',
        cropped: false,
      });
      setPreviewItem(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not insert image.');
    } finally {
      setSelectingId(null);
    }
  };

  const handleOpenCropForItem = async (item: StockImageItem) => {
    setPreparingCrop(true);
    setError(null);
    try {
      const fetched = await fetchStockImageDataUrlClient(item.fullUrl || item.previewUrl);
      const ext = fetched.mimeType.includes('png') ? 'png' : fetched.mimeType.includes('webp') ? 'webp' : 'jpg';
      const file = dataUrlToFile(
        fetched.dataUrl,
        fetched.mimeType,
        `${item.provider}-${item.externalId}.${ext}`,
      );
      setCropSourceItem(item);
      setCropFile(file);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load image for cropping.');
    } finally {
      setPreparingCrop(false);
    }
  };

  const handleApplyCrop = async (result: CroppedImageResult) => {
    if (!cropSourceItem) return;
    if (cropSourceItem.provider === 'unsplash' && cropSourceItem.downloadLocation) {
      void trackUnsplashDownloadClient(cropSourceItem.downloadLocation);
    }
    const attribution = toStockAttribution(cropSourceItem);
    await onSelect({
      item: cropSourceItem,
      attribution,
      imageUrl: result.dataUrl,
      mimeType: result.mimeType,
      cropped: true,
    });
    setCropFile(null);
    setCropSourceItem(null);
    setPreviewItem(null);
  };

  const bothUnconfigured =
    status && !status.enabled.pixabay && !status.enabled.unsplash;

  return (
    <div className="space-y-4">
      {bothUnconfigured && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <div className="space-y-1">
            <p className="font-semibold">Stock image providers are not configured yet</p>
            <p className="opacity-90">
              An administrator needs to add a Pixabay API key or Unsplash Access Key in the Admin Panel (or server environment variables). You can still use free AI Horde generation or upload your own images.
            </p>
          </div>
        </div>
      )}

      {/* Search Form */}
      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="flex flex-wrap sm:flex-nowrap gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search photos & illustrations (e.g., misty mountain sunrise)..."
              aria-label="Search stock images"
              className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 whitespace-nowrap"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
            Search
          </button>
          {onRegenerateQuery && (
            <button
              type="button"
              onClick={handleRegenerate}
              disabled={loading}
              title="Suggest another query from this scene"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1C2232] whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
              Suggest Query
            </button>
          )}
        </div>

        {/* Simple Primary Filters */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Image provider"
            value={provider}
            onChange={(e) => setProvider(e.target.value as typeof provider)}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200"
          >
            <option value="all">All providers</option>
            <option value="pixabay">Pixabay</option>
            <option value="unsplash">Unsplash</option>
          </select>

          <select
            aria-label="Image type"
            value={imageType}
            onChange={(e) => setImageType(e.target.value as StockImageTypeFilter)}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200"
          >
            <option value="all">All types</option>
            <option value="photo">Photos</option>
            <option value="illustration">Illustrations (Pixabay)</option>
            <option value="vector">Vectors (Pixabay)</option>
          </select>

          <select
            aria-label="Image orientation"
            value={orientation}
            onChange={(e) => setOrientation(e.target.value as StockOrientationFilter)}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200"
          >
            <option value="all">Any orientation</option>
            <option value="landscape">Landscape</option>
            <option value="portrait">Portrait</option>
            <option value="square">Square</option>
          </select>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
            className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-[#1C2232]"
          >
            <span>More Filters</span>
            {showAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Collapsed Advanced Filters (Pixabay category & color) */}
        {showAdvanced && (
          <div className="grid sm:grid-cols-3 gap-2.5 p-3 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50/70 dark:bg-[#0B0F19] text-xs">
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Category (Pixabay)
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200"
              >
                <option value="">Any category</option>
                {(status?.categories || []).map((cat) => (
                  <option key={cat} value={cat}>
                    {cat.charAt(0).toUpperCase() + cat.slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">
                Dominant Color (Pixabay)
              </label>
              <select
                value={colors}
                onChange={(e) => setColors(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200"
              >
                <option value="">Any color</option>
                {(status?.colors || []).map((c) => (
                  <option key={c} value={c}>
                    {c.charAt(0).toUpperCase() + c.slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => {
                  setCategory('');
                  setColors('');
                }}
                className="w-full px-3 py-1.5 rounded-md border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-[#141925]"
              >
                Reset Advanced
              </button>
            </div>
          </div>
        )}
      </form>

      {/* Non-blocking Provider Notices & Errors */}
      {notices.length > 0 && (
        <div className="rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
          {notices.map((note, idx) => (
            <p key={idx}>{note}</p>
          ))}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void executeSearch({ q: query, targetPage: 1, append: false })}
            className="inline-flex items-center gap-1 underline font-medium shrink-0"
          >
            <RefreshCw className="w-3 h-3" /> Retry
          </button>
        </div>
      )}

      {/* Results Grid */}
      {loading ? (
        <div className={`grid ${compact ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'} gap-3`}>
          {Array.from({ length: compact ? 6 : 8 }).map((_, i) => (
            <div
              key={i}
              className="aspect-[4/3] rounded-lg bg-slate-200/70 dark:bg-[#1C2232] animate-pulse"
            />
          ))}
        </div>
      ) : results.length > 0 ? (
        <div className="space-y-4">
          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>
              Showing <strong className="text-slate-800 dark:text-slate-200">{results.length}</strong> of{' '}
              {totalEstimated.toLocaleString()} matches
            </span>
            <span>Click any image to preview, crop, and insert</span>
          </div>

          <div
            className={`grid ${
              compact ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'
            } gap-3`}
          >
            {results.map((item) => (
              <div
                key={item.id}
                className="group rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] overflow-hidden flex flex-col"
              >
                <button
                  type="button"
                  onClick={() => setPreviewItem(item)}
                  className="relative aspect-[4/3] w-full bg-slate-100 dark:bg-[#0B0F19] overflow-hidden focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-500"
                >
                  <img
                    src={item.thumbnailUrl}
                    alt={item.alt}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                  />
                  <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-slate-950/70 text-[10px] font-medium text-white uppercase tracking-wide">
                    {item.sourceName}
                  </span>
                  {item.type !== 'photo' && (
                    <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-indigo-600/85 text-[10px] font-medium text-white capitalize">
                      {item.type}
                    </span>
                  )}
                </button>
                <div className="p-2 flex items-center justify-between gap-2 text-[11px]">
                  <span className="truncate text-slate-600 dark:text-slate-300" title={item.photographer}>
                    {item.photographer}
                  </span>
                  <button
                    type="button"
                    disabled={selectingId === item.id}
                    onClick={() => void handleDirectSelect(item)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-semibold shrink-0 disabled:opacity-50"
                  >
                    {selectingId === item.id ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Check className="w-3 h-3" />
                    )}
                    {compact ? 'Use' : selectLabel}
                  </button>
                </div>
              </div>
            ))}
          </div>

          {hasMore && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void executeSearch({ q: query, targetPage: page + 1, append: true })}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1C2232] disabled:opacity-50"
              >
                {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Load More Images
              </button>
            </div>
          )}
        </div>
      ) : hasSearched ? (
        <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-2">
          <ImageIcon className="w-7 h-7 mx-auto opacity-50" />
          <p className="font-medium text-slate-700 dark:text-slate-200">No matching images found</p>
          <p>Try broader keywords, switch orientation to &ldquo;Any orientation&rdquo;, or pick All providers.</p>
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] p-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-1.5">
          <Search className="w-6 h-6 mx-auto opacity-50" />
          <p className="font-medium text-slate-700 dark:text-slate-200">
            Search free photography &amp; illustrations
          </p>
          <p>Results come from Pixabay and Unsplash without using any AI generation credits.</p>
        </div>
      )}

      {/* Preview Modal */}
      {previewItem && !cropFile && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="w-full max-w-3xl rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-[#242B3D]">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  {previewItem.title}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                  {previewItem.sourceName} · {previewItem.width}×{previewItem.height}px · {previewItem.type}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                aria-label="Close preview"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-slate-100 dark:bg-[#0B0F19] flex items-center justify-center max-h-[60vh] overflow-hidden p-2">
              <img
                src={previewItem.previewUrl}
                alt={previewItem.alt}
                referrerPolicy="no-referrer"
                className="max-h-[56vh] w-auto object-contain rounded-lg"
              />
            </div>

            <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-200 dark:border-[#242B3D]">
              <div className="text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
                <p>
                  {previewItem.provider === 'unsplash' ? 'Photo by ' : 'By '}
                  {isSafeExternalHref(previewItem.photographerUrl) ? (
                    <a
                      href={previewItem.photographerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold underline hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      {previewItem.photographer}
                    </a>
                  ) : (
                    <span className="font-semibold">{previewItem.photographer}</span>
                  )}{' '}
                  on{' '}
                  {isSafeExternalHref(previewItem.pageUrl) ? (
                    <a
                      href={previewItem.pageUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 font-semibold underline hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      {previewItem.sourceName}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  ) : (
                    <span className="font-semibold">{previewItem.sourceName}</span>
                  )}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{previewItem.licenseNote}</p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={preparingCrop}
                  onClick={() => void handleOpenCropForItem(previewItem)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-50"
                >
                  {preparingCrop ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Crop className="w-3.5 h-3.5" />}
                  Crop &amp; Adjust
                </button>
                <button
                  type="button"
                  disabled={selectingId === previewItem.id}
                  onClick={() => void handleDirectSelect(previewItem)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
                >
                  {selectingId === previewItem.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  {selectLabel}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Optional Crop / Resize / Adjust Modal */}
      {cropFile && (
        <ImageCropAdjustModal
          file={cropFile}
          title="Crop & Adjust Stock Image"
          defaultAspect={defaultAspect}
          onCancel={() => {
            setCropFile(null);
            setCropSourceItem(null);
          }}
          onApply={handleApplyCrop}
        />
      )}
    </div>
  );
}
