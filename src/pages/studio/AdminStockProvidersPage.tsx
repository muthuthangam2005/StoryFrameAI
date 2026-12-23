import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { StudioLayout } from '../../components/StudioLayout';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import {
  fetchAdminStockProviders,
  removeAdminStockProviderKey,
  saveAdminStockProviderKey,
  setAdminUnsplashTier,
  testAdminStockProvider,
  type StockProviderId,
  type StockProviderPublicStatus,
  type UnsplashTier,
} from '../../lib/stockImageClient';

export function AdminStockProvidersPage() {
  const { user, isAdmin } = useAuth();
  const { notify } = useToast();

  const [providers, setProviders] = useState<StockProviderPublicStatus[]>([]);
  const [unsplashTier, setUnsplashTier] = useState<UnsplashTier>('demo');
  const [loading, setLoading] = useState(true);
  const [keyInputs, setKeyInputs] = useState<Record<StockProviderId, string>>({
    pixabay: '',
    unsplash: '',
  });
  const [busy, setBusy] = useState<Record<StockProviderId, boolean>>({
    pixabay: false,
    unsplash: false,
  });
  const [tierBusy, setTierBusy] = useState(false);

  const loadProviders = async () => {
    setLoading(true);
    try {
      const res = await fetchAdminStockProviders();
      setProviders(res.providers || []);
      if (res.unsplashTier) setUnsplashTier(res.unsplashTier);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load stock provider settings.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAdmin) {
      void loadProviders();
    }
  }, [isAdmin]);

  if (!isAdmin) {
    return (
      <StudioLayout title="Access Denied">
        <div className="max-w-lg mx-auto rounded-2xl border border-rose-500/40 bg-rose-500/10 p-8 text-center">
          <ShieldAlert className="w-8 h-8 text-rose-500 mx-auto" />
          <h1 className="mt-3 text-xl font-bold text-slate-900 dark:text-white">
            Administrator Access Required
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            Stock image provider keys and usage metrics are strictly restricted to verified administrators.
          </p>
        </div>
      </StudioLayout>
    );
  }

  const handleSaveKey = async (provider: StockProviderId) => {
    const val = keyInputs[provider].trim();
    if (!val) {
      notify(`Enter a ${provider === 'pixabay' ? 'Pixabay' : 'Unsplash'} key first.`, 'error');
      return;
    }
    setBusy((prev) => ({ ...prev, [provider]: true }));
    try {
      const res = await saveAdminStockProviderKey(provider, val);
      setProviders(res.providers);
      setKeyInputs((prev) => ({ ...prev, [provider]: '' }));
      notify(`${res.status.label} key saved securely on the server.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not save provider key.', 'error');
    } finally {
      setBusy((prev) => ({ ...prev, [provider]: false }));
    }
  };

  const handleTestKey = async (provider: StockProviderId) => {
    setBusy((prev) => ({ ...prev, [provider]: true }));
    try {
      const res = await testAdminStockProvider(provider);
      setProviders(res.providers);
      notify(res.message, res.ok ? 'success' : 'error');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Connection test failed.', 'error');
    } finally {
      setBusy((prev) => ({ ...prev, [provider]: false }));
    }
  };

  const handleRemoveKey = async (provider: StockProviderId) => {
    setBusy((prev) => ({ ...prev, [provider]: true }));
    try {
      const res = await removeAdminStockProviderKey(provider);
      setProviders(res.providers);
      notify(`${provider === 'pixabay' ? 'Pixabay' : 'Unsplash'} admin-saved key removed.`, 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not remove provider key.', 'error');
    } finally {
      setBusy((prev) => ({ ...prev, [provider]: false }));
    }
  };

  const handleTierChange = async (tier: UnsplashTier) => {
    if (tier === unsplashTier) return;
    setTierBusy(true);
    try {
      const res = await setAdminUnsplashTier(tier);
      setUnsplashTier(res.unsplashTier);
      setProviders(res.providers);
      notify(
        `Unsplash limit switched to ${tier === 'production' ? 'Production (5,000 req/hr)' : 'Demo (50 req/hr)'}.`,
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update Unsplash tier.', 'error');
    } finally {
      setTierBusy(false);
    }
  };

  return (
    <StudioLayout title="Admin — Stock Image Providers">
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <Link
              to="/app/admin"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Admin Console
            </Link>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
                Stock Image Providers
              </h1>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <ShieldCheck className="w-3.5 h-3.5" />
                Admin Only
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-2xl">
              Manage server-side Pixabay and Unsplash keys shared by all signed-in StoryFrame AI users. Keys are encrypted in server memory or read from <code className="font-mono-num">PIXABAY_API_KEY</code> and <code className="font-mono-num">UNSPLASH_ACCESS_KEY</code> environment variables, and are never sent to the browser. Signed in as {user?.email}.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadProviders()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] hover:bg-slate-50 dark:hover:bg-[#1C2232] shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Usage
          </button>
        </div>

        {/* Provider Cards */}
        <div className="grid lg:grid-cols-2 gap-6">
          {loading && providers.length === 0 ? (
            <>
              <div className="h-80 rounded-xl bg-slate-200/70 dark:bg-[#1C2232] animate-pulse" />
              <div className="h-80 rounded-xl bg-slate-200/70 dark:bg-[#1C2232] animate-pulse" />
            </>
          ) : (
            providers.map((sp) => {
              const isBusy = busy[sp.provider];
              const usage = sp.usage;
              const isUnsplash = sp.provider === 'unsplash';
              const badgeTone =
                sp.status === 'connected'
                  ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                  : sp.status === 'invalid_key' || sp.status === 'error'
                    ? 'text-rose-700 dark:text-rose-300 bg-rose-500/10 border-rose-500/30'
                    : sp.status === 'rate_limited'
                      ? 'text-amber-700 dark:text-amber-300 bg-amber-500/10 border-amber-500/30'
                      : sp.configured
                        ? 'text-indigo-700 dark:text-indigo-300 bg-indigo-500/10 border-indigo-500/30'
                        : 'text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-[#0B0F19] border-slate-200 dark:border-[#242B3D]';
              const docsUrl =
                sp.provider === 'pixabay'
                  ? 'https://pixabay.com/api/docs/'
                  : 'https://unsplash.com/developers';

              return (
                <section
                  key={sp.provider}
                  className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-5 flex flex-col"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <ImageIcon className="w-4 h-4 text-indigo-500" />
                        <h2 className="text-lg font-bold text-slate-900 dark:text-white">{sp.label}</h2>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{sp.rateLimitNote}</p>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 text-[10px] font-semibold rounded border uppercase tracking-wide shrink-0 ${badgeTone}`}
                    >
                      {sp.status.replace('_', ' ')}
                    </span>
                  </div>

                  {/* Credential Status */}
                  <div className="rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] p-3.5 text-xs space-y-1">
                    {sp.configured ? (
                      <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-200 font-medium font-mono-num">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                        <span>
                          Key ending in ••••{sp.last4} ({sp.source === 'admin' ? 'Admin Panel' : 'Environment variable'})
                        </span>
                      </div>
                    ) : (
                      <p className="text-slate-600 dark:text-slate-400 font-medium">
                        Not configured — add a key below or set <code className="font-mono-num">{sp.provider === 'pixabay' ? 'PIXABAY_API_KEY' : 'UNSPLASH_ACCESS_KEY'}</code>.
                      </p>
                    )}
                    {sp.message && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">{sp.message}</p>
                    )}
                    {sp.testedAt && (
                      <p className="text-[11px] text-slate-400 font-mono-num">
                        Last tested: {new Date(sp.testedAt).toLocaleString()}
                      </p>
                    )}
                  </div>

                  {/* Unsplash Tier Selector */}
                  {isUnsplash && (
                    <div className="space-y-1.5">
                      <span className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                        Unsplash API Rate-Limit Tier
                      </span>
                      <div className="inline-flex rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] p-1 gap-1">
                        {(['demo', 'production'] as UnsplashTier[]).map((t) => (
                          <button
                            key={t}
                            type="button"
                            disabled={tierBusy}
                            onClick={() => void handleTierChange(t)}
                            className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                              unsplashTier === t
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1C2232]'
                            }`}
                          >
                            {t === 'demo' ? 'Demo (50 / hr)' : 'Production (5,000 / hr)'}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Key Update Form */}
                  <div className="space-y-2">
                    <label
                      htmlFor={`key-${sp.provider}`}
                      className="block text-xs font-medium text-slate-600 dark:text-slate-300"
                    >
                      {sp.configured ? `Replace ${sp.label} key` : `Add ${sp.label} API key`}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id={`key-${sp.provider}`}
                        type="password"
                        autoComplete="new-password"
                        value={keyInputs[sp.provider]}
                        onChange={(e) =>
                          setKeyInputs((prev) => ({ ...prev, [sp.provider]: e.target.value }))
                        }
                        placeholder={`Paste ${sp.label} ${isUnsplash ? 'Access Key' : 'API key'}...`}
                        className="flex-1 min-w-0 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        disabled={isBusy || !keyInputs[sp.provider].trim()}
                        onClick={() => void handleSaveKey(sp.provider)}
                        className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 whitespace-nowrap"
                      >
                        {isBusy ? 'Saving...' : 'Save Key'}
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={isBusy || !sp.configured}
                        onClick={() => void handleTestKey(sp.provider)}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-40"
                      >
                        Test Connection
                      </button>
                      {sp.source === 'admin' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRemoveKey(sp.provider)}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-40"
                        >
                          Remove Admin Key
                        </button>
                      )}
                      <a
                        href={docsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-auto inline-flex items-center gap-1 text-xs text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        Official Docs
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>

                  {/* Separate Provider Usage Metrics */}
                  {usage && (
                    <div className="pt-4 border-t border-slate-200 dark:border-[#242B3D] space-y-2.5 mt-auto">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          Usage &amp; Quota
                        </span>
                        <span className="font-mono-num text-slate-500 dark:text-slate-400">
                          {usage.windowUsed} / {usage.windowLimit.toLocaleString()} {usage.windowLabel}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                        <div className="rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] p-2">
                          <div className="text-[10px] text-slate-500">Searches</div>
                          <div className="text-sm font-bold font-mono-num text-slate-900 dark:text-white">
                            {usage.totalSearches}
                          </div>
                        </div>
                        <div className="rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] p-2">
                          <div className="text-[10px] text-slate-500">
                            {isUnsplash ? 'Downloads' : 'Cache Hits'}
                          </div>
                          <div className="text-sm font-bold font-mono-num text-slate-900 dark:text-white">
                            {isUnsplash ? usage.downloadTracks : usage.cacheHits}
                          </div>
                        </div>
                        <div className="rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] p-2">
                          <div className="text-[10px] text-slate-500">Rate Limits</div>
                          <div className="text-sm font-bold font-mono-num text-slate-900 dark:text-white">
                            {usage.rateLimitHits}
                          </div>
                        </div>
                        <div className="rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] p-2">
                          <div className="text-[10px] text-slate-500">Errors</div>
                          <div className="text-sm font-bold font-mono-num text-slate-900 dark:text-white">
                            {usage.errors}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                        <span>
                          {usage.liveRemaining !== null && usage.liveLimit !== null
                            ? `Upstream remaining: ${usage.liveRemaining} / ${usage.liveLimit}`
                            : isUnsplash
                              ? 'Upstream remaining: pending first search'
                              : `Cached queries (24h): ${usage.cacheEntries}`}
                        </span>
                        {usage.lastRequestAt && (
                          <span>Last call: {new Date(usage.lastRequestAt).toLocaleTimeString()}</span>
                        )}
                      </div>
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>

        {/* Compliance Summary Note */}
        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] p-4 text-xs text-slate-600 dark:text-slate-300 space-y-1">
          <p className="font-semibold text-slate-800 dark:text-slate-200">
            Compliance &amp; Fallback Policy
          </p>
          <p>
            Ordinary users search without entering API credentials. Pixabay enforces <code className="font-mono-num">safesearch=true</code> and caches responses up to 24 hours; Unsplash hotlinks official URLs, appends referral attribution, and tracks downloads through the backend proxy. If one provider is unavailable or reaches its quota, search falls back to the other free provider and never switches silently to a paid service.
          </p>
        </div>
      </div>
    </StudioLayout>
  );
}
