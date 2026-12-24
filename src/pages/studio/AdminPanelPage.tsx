import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { StudioLayout } from '../../components/StudioLayout';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { apiRequest } from '../../lib/apiClient';
import {
  fetchAdminFirestoreStats,
  saveGlobalAdminConfig,
  updateFeedbackStatus,
  updateReportStatus,
} from '../../lib/projectService';
import {
  fetchAdminStockProviders,
  type StockProviderPublicStatus,
} from '../../lib/stockImageClient';

interface RuntimeOverview {
  uptimeSeconds: number;
  totalRequestsHandled: number;
  rateLimitHits: number;
  aiHordeDailyLimit: number;
  firestoreSyncEnabled?: boolean;
  durability?: {
    engine: string;
    contactCount: number;
    trackedJobCount: number;
    quotaUsersToday: number;
    firestoreSyncEnabled: boolean;
    lastFirestoreSyncAt: string | null;
  };
  recentErrorLogs: Array<{ id: string; timestamp: string; route: string; message: string }>;
  contactSubmissions: Array<{ id: string; name: string; email: string; topic: string; message: string; createdAt: string }>;
}

export function AdminPanelPage() {
  const { user, isAdmin, adminConfig, reloadAdminConfig } = useAuth();
  const { notify } = useToast();

  const [runtime, setRuntime] = useState<RuntimeOverview | null>(null);
  const [userCount, setUserCount] = useState(0);
  const [projectCount, setProjectCount] = useState(0);
  const [feedbackList, setFeedbackList] = useState<Array<Record<string, unknown>>>([]);
  const [reportList, setReportList] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(true);

  const [announcementEnabled, setAnnouncementEnabled] = useState(Boolean(adminConfig?.announcementEnabled));
  const [announcement, setAnnouncement] = useState(adminConfig?.announcement || '');
  const [adsEnabled, setAdsEnabled] = useState(adminConfig?.adsEnabled ?? true);
  const [sponsorMessage, setSponsorMessage] = useState(adminConfig?.sponsorMessage || '');
  const [sponsorUrl, setSponsorUrl] = useState(adminConfig?.sponsorUrl || '');
  const [flags, setFlags] = useState<Record<string, boolean>>({
    videoStudio: adminConfig?.featureFlags?.videoStudio ?? true,
    comicCreator: adminConfig?.featureFlags?.comicCreator ?? true,
    byokVault: adminConfig?.featureFlags?.byokVault ?? true,
    documentOcr: adminConfig?.featureFlags?.documentOcr ?? true,
  });
  const [aiHordeLimitInput, setAiHordeLimitInput] = useState(20);
  const [savingHordeLimit, setSavingHordeLimit] = useState(false);
  const [savingFirestoreSync, setSavingFirestoreSync] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [stockProviders, setStockProviders] = useState<StockProviderPublicStatus[]>([]);

  const loadAdminData = async () => {
    setLoading(true);
    try {
      const [rt, fsStats, stockRes] = await Promise.all([
        apiRequest<RuntimeOverview>('/api/admin/overview'),
        fetchAdminFirestoreStats(),
        fetchAdminStockProviders().catch(() => ({ providers: [] as StockProviderPublicStatus[] })),
      ]);
      setRuntime(rt);
      if (typeof rt.aiHordeDailyLimit === 'number') {
        setAiHordeLimitInput(rt.aiHordeDailyLimit);
      }
      setStockProviders(stockRes.providers || []);
      setUserCount(fsStats.userCount);
      setProjectCount(fsStats.projectCount);
      setFeedbackList(fsStats.feedbackList);
      setReportList(fsStats.reportList);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load admin overview.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAdmin) {
      void loadAdminData();
    }
  }, [isAdmin]);

  useEffect(() => {
    if (adminConfig) {
      setAnnouncementEnabled(Boolean(adminConfig.announcementEnabled));
      setAnnouncement(adminConfig.announcement || '');
      setAdsEnabled(adminConfig.adsEnabled ?? true);
      setSponsorMessage(adminConfig.sponsorMessage || '');
      setSponsorUrl(adminConfig.sponsorUrl || '');
      if (adminConfig.featureFlags) {
        setFlags(adminConfig.featureFlags);
      }
    }
  }, [adminConfig]);

  if (!isAdmin) {
    return (
      <StudioLayout title="Access Denied">
        <div className="max-w-lg mx-auto rounded-2xl border border-rose-500/40 bg-rose-500/10 p-8 text-center">
          <ShieldAlert className="w-8 h-8 text-rose-500 mx-auto" />
          <h1 className="mt-3 text-xl font-bold text-slate-900 dark:text-white">Administrator Access Required</h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            This console is restricted to verified platform administrators.
          </p>
        </div>
      </StudioLayout>
    );
  }

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSavingConfig(true);
    try {
      await saveGlobalAdminConfig(user.uid, {
        announcementEnabled,
        announcement,
        adsEnabled,
        sponsorMessage,
        sponsorUrl,
        featureFlags: flags,
      });
      await reloadAdminConfig();
      notify('Global platform configuration updated.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save config.', 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveAiHordeLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingHordeLimit(true);
    try {
      const res = await apiRequest<{ ok: boolean; aiHordeDailyLimit: number }>('/api/admin/config', {
        method: 'POST',
        body: { aiHordeDailyLimit: Math.max(1, Math.min(500, Math.round(aiHordeLimitInput || 20))) },
      });
      setAiHordeLimitInput(res.aiHordeDailyLimit);
      setRuntime((prev) => (prev ? { ...prev, aiHordeDailyLimit: res.aiHordeDailyLimit } : prev));
      notify(`Updated free AI Horde limit to ${res.aiHordeDailyLimit} images/day.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update daily image limit.', 'error');
    } finally {
      setSavingHordeLimit(false);
    }
  };

  const handleToggleFirestoreSync = async (nextEnabled: boolean) => {
    setSavingFirestoreSync(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        firestoreSyncEnabled: boolean;
        durability?: RuntimeOverview['durability'];
      }>('/api/admin/config', {
        method: 'POST',
        body: { firestoreSyncEnabled: nextEnabled },
      });
      setRuntime((prev) =>
        prev
          ? {
              ...prev,
              firestoreSyncEnabled: res.firestoreSyncEnabled,
              durability: res.durability ?? prev.durability,
            }
          : prev,
      );
      notify(
        res.firestoreSyncEnabled
          ? 'Enabled SQLite-to-Firestore contact sync.'
          : 'Disabled Firestore contact sync (SQLite WAL remains active).',
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update Firestore sync setting.', 'error');
    } finally {
      setSavingFirestoreSync(false);
    }
  };

  return (
    <StudioLayout title="Admin Panel">
      <div className="space-y-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400">
              <ShieldCheck className="w-4 h-4" />
              <span>Verified Admin Session · {user?.email}</span>
            </div>
            <h1 className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">Admin Console</h1>
            <p className="text-xs text-slate-500">
              User BYOK API keys are strictly isolated and never exposed in admin views or logs.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAdminData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Metrics
          </button>
        </div>

        {/* Metrics Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 border-y border-slate-200 dark:border-[#242B3D] divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-[#242B3D]">
          {[
            { label: 'Users', val: userCount },
            { label: 'Projects', val: projectCount },
            { label: 'API Requests', val: runtime?.totalRequestsHandled ?? 0 },
            { label: 'Rate Limit Hits', val: runtime?.rateLimitHits ?? 0 },
            { label: 'Uptime (sec)', val: runtime?.uptimeSeconds ?? 0 },
          ].map((m) => (
            <div key={m.label} className="py-4 px-3">
              <div className="text-xs text-slate-500">{m.label}</div>
              <div className="mt-1 text-2xl font-bold font-mono-num text-slate-900 dark:text-white">
                {m.val.toLocaleString()}
              </div>
            </div>
          ))}
        </div>

        {/* AI Horde Daily Free Allowance Setting */}
        <form
          onSubmit={handleSaveAiHordeLimit}
          className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 flex flex-col sm:flex-row sm:items-end justify-between gap-4"
        >
          <div className="space-y-1 max-w-lg">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              AI Horde Free Daily Image Allowance
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Controls how many completed anonymous AI Horde images each signed-in user can generate per UTC day. Users supplying their own key bypass this shared limit.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              type="number"
              min={1}
              max={500}
              value={aiHordeLimitInput}
              onChange={(e) => setAiHordeLimitInput(Number(e.target.value))}
              aria-label="Daily free AI Horde image limit"
              className="w-24 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] font-mono-num"
            />
            <button
              type="submit"
              disabled={savingHordeLimit}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 whitespace-nowrap"
            >
              {savingHordeLimit ? 'Saving...' : 'Update Limit'}
            </button>
          </div>
        </form>

        {/* Server Durable Storage (SQLite WAL + Optional Firestore Sync) */}
        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Server Durable Storage (SQLite WAL + Optional Firestore Sync)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Contact inquiries, tracked AI Horde jobs, daily free-tier quotas, and runtime settings persist in WAL-mode SQLite across server restarts.
            </p>
            <div className="text-xs font-mono-num text-slate-600 dark:text-slate-300">
              Engine: {runtime?.durability?.engine ?? 'sqlite-wal'} · Contacts: {(runtime?.durability?.contactCount ?? 0).toLocaleString()} · Tracked Jobs: {(runtime?.durability?.trackedJobCount ?? 0).toLocaleString()} · Active Quotas Today: {(runtime?.durability?.quotaUsersToday ?? 0).toLocaleString()}
              {runtime?.durability?.lastFirestoreSyncAt ? ` · Last Sync: ${runtime.durability.lastFirestoreSyncAt}` : ''}
            </div>
          </div>
          <button
            type="button"
            disabled={savingFirestoreSync}
            onClick={() => void handleToggleFirestoreSync(!runtime?.firestoreSyncEnabled)}
            className={`px-4 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
              runtime?.firestoreSyncEnabled
                ? 'bg-emerald-600 hover:bg-emerald-700 border-emerald-600 text-white'
                : 'border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1C2232]'
            }`}
          >
            {savingFirestoreSync
              ? 'Updating...'
              : runtime?.firestoreSyncEnabled
                ? 'Firestore Sync: On'
                : 'Firestore Sync: Off'}
          </button>
        </div>

        {/* Stock Image Providers Summary Link */}
        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Stock Image Search Providers (Pixabay &amp; Unsplash)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Manage server-side API keys, Unsplash Demo/Production rate-limit tiers, and per-provider usage tracking on the dedicated settings page.
            </p>
            <div className="flex flex-wrap gap-2 text-[11px]">
              {stockProviders.map((sp) => (
                <span
                  key={sp.provider}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-700 dark:text-slate-300 font-mono-num"
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      sp.status === 'connected'
                        ? 'bg-emerald-500'
                        : sp.configured
                          ? 'bg-indigo-500'
                          : 'bg-slate-400'
                    }`}
                  />
                  {sp.label}: {sp.configured ? `••••${sp.last4} (${sp.status.replace('_', ' ')})` : 'not configured'}
                </span>
              ))}
            </div>
          </div>
          <Link
            to="/app/admin/stock-providers"
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap shrink-0"
          >
            Manage Providers
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        {/* Global Config & Feature Flags */}
        <form
          onSubmit={handleSaveConfig}
          className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-5"
        >
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Announcements, Sponsor Slots & Feature Flags
          </h2>

          <div className="grid sm:grid-cols-2 gap-4">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={announcementEnabled}
                onChange={(e) => setAnnouncementEnabled(e.target.checked)}
                className="accent-indigo-600"
              />
              Show Global Studio Banner Announcement
            </label>
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={adsEnabled}
                onChange={(e) => setAdsEnabled(e.target.checked)}
                className="accent-indigo-600"
              />
              Enable Non-Intrusive Sponsor Slots
            </label>
          </div>

          <div className="grid sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Announcement Message
              </label>
              <input
                value={announcement}
                onChange={(e) => setAnnouncement(e.target.value)}
                placeholder="Platform notice..."
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Sponsor / Affiliate Copy
              </label>
              <input
                value={sponsorMessage}
                onChange={(e) => setSponsorMessage(e.target.value)}
                placeholder="Disclosed sponsor message..."
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Sponsor Destination URL
              </label>
              <input
                value={sponsorUrl}
                onChange={(e) => setSponsorUrl(e.target.value)}
                placeholder="https://..."
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
            {Object.entries(flags).map(([key, enabled]) => (
              <label
                key={key}
                className="flex items-center gap-2 text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D]"
              >
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setFlags((prev) => ({ ...prev, [key]: e.target.checked }))}
                  className="accent-indigo-600"
                />
                <span>{key}</span>
              </label>
            ))}
          </div>

          <button
            type="submit"
            disabled={savingConfig}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
          >
            {savingConfig ? 'Saving...' : 'Publish Global Config'}
          </button>
        </form>

        {/* Moderation Reports & Feedback Queue */}
        <div className="grid lg:grid-cols-2 gap-6">
          <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              User Feedback ({feedbackList.length})
            </h2>
            {feedbackList.length === 0 ? (
              <p className="text-xs text-slate-500">No feedback submissions yet.</p>
            ) : (
              <div className="space-y-3 max-h-80 overflow-y-auto">
                {feedbackList.map((fb) => (
                  <div
                    key={String(fb.id)}
                    className="p-3 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-xs space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900 dark:text-white">{String(fb.subject || '')}</span>
                      <span className="font-mono-num text-slate-500">
                        {String(fb.category)} · {String(fb.status)}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">{String(fb.message || '')}</p>
                    <div className="flex gap-2">
                      {(['open', 'reviewed', 'resolved'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={async () => {
                            await updateFeedbackStatus(String(fb.id), st);
                            await loadAdminData();
                          }}
                          className="px-2 py-0.5 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-slate-200 dark:hover:bg-[#1C2232]"
                        >
                          Mark {st}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Moderation Reports ({reportList.length})
            </h2>
            {reportList.length === 0 ? (
              <p className="text-xs text-slate-500">No safety reports filed.</p>
            ) : (
              <div className="space-y-3 max-h-80 overflow-y-auto">
                {reportList.map((rep) => (
                  <div
                    key={String(rep.id)}
                    className="p-3 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-xs space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {String(rep.targetType)} · {String(rep.reason)}
                      </span>
                      <span className="font-mono-num text-slate-500">{String(rep.status)}</span>
                    </div>
                    {Boolean(rep.details) && <p className="text-slate-600 dark:text-slate-300">{String(rep.details)}</p>}
                    <div className="flex gap-2">
                      {(['pending', 'reviewed', 'dismissed'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={async () => {
                            await updateReportStatus(String(rep.id), st);
                            await loadAdminData();
                          }}
                          className="px-2 py-0.5 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-slate-200 dark:hover:bg-[#1C2232]"
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Contact Submissions & Sanitized Server Errors */}
        <div className="grid lg:grid-cols-2 gap-6">
          <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Public Contact Inquiries ({runtime?.contactSubmissions.length ?? 0})
            </h2>
            {!runtime?.contactSubmissions.length ? (
              <p className="text-xs text-slate-500">No contact form inquiries since server start.</p>
            ) : (
              <div className="space-y-2.5 max-h-64 overflow-y-auto">
                {runtime.contactSubmissions.map((c) => (
                  <div key={c.id} className="p-3 rounded-lg border border-slate-200 dark:border-[#242B3D] text-xs space-y-1">
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {c.name} ({c.email}) · {c.topic}
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">{c.message}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Sanitized Server Logs ({runtime?.recentErrorLogs?.length ?? 0})
            </h2>
            {!runtime?.recentErrorLogs?.length ? (
              <p className="text-xs text-slate-500">Zero runtime errors recorded.</p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto font-mono-num text-[11px]">
                {runtime.recentErrorLogs.map((err) => (
                  <div key={err.id} className="p-2.5 rounded border border-slate-200 dark:border-[#242B3D]">
                    <div className="text-slate-500">
                      {err.timestamp} · {err.route}
                    </div>
                    <div className="text-rose-500 mt-0.5">{err.message}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </StudioLayout>
  );
}
