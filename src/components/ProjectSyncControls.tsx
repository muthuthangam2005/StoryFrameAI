import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  HardDrive,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useProjects } from '../context/ProjectContext';
import { useToast } from '../context/ToastContext';
import { listProjectVersions } from '../lib/projectService';
import type { ProjectVersion, StoryProject } from '../types/storyframe';

export function ProjectSyncStatusInline({
  projectId,
  onOpenConflict,
}: {
  projectId: string;
  onOpenConflict?: (projectId: string) => void;
}) {
  const { getSyncInfo, retryProjectSync } = useProjects();
  const [retrying, setRetrying] = useState(false);
  const info = getSyncInfo(projectId);

  const handleRetry = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setRetrying(true);
    try {
      await retryProjectSync(projectId);
    } catch {
      // Error surfaced via toast & syncState
    } finally {
      setRetrying(false);
    }
  };

  if (info.status === 'conflict') {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>Conflict</span>
        {onOpenConflict && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenConflict(projectId);
            }}
            className="underline font-semibold hover:text-amber-700 dark:hover:text-amber-300"
          >
            Resolve
          </button>
        )}
      </span>
    );
  }

  if (info.status === 'failed') {
    return (
      <span
        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-rose-600 dark:text-rose-400"
        title={info.lastError || 'Cloud sync failed'}
      >
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>Sync failed</span>
        <button
          type="button"
          disabled={retrying}
          onClick={(e) => void handleRetry(e)}
          className="inline-flex items-center gap-0.5 underline font-semibold hover:text-rose-700 dark:hover:text-rose-300 disabled:opacity-50"
        >
          {retrying ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
          <span>Retry</span>
        </button>
      </span>
    );
  }

  if (info.status === 'saving' || info.status === 'syncing') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-indigo-600 dark:text-indigo-400 font-mono-num">
        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
        <span>{info.status === 'syncing' ? 'Syncing...' : 'Saving...'}</span>
      </span>
    );
  }

  if (info.status === 'saved_local') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400 font-mono-num">
        <HardDrive className="w-3 h-3 shrink-0" />
        <span>Saved locally</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 font-mono-num">
      <CheckCircle2 className="w-3 h-3 shrink-0" />
      <span>Synced</span>
    </span>
  );
}

export function LocalDraftUploadBanner() {
  const { user } = useAuth();
  const { localDraftUploadCount, uploadingLocalDrafts, uploadLocalDraftsToCloud } = useProjects();
  const { notify } = useToast();

  if (!user?.emailVerified || localDraftUploadCount <= 0) return null;

  return (
    <div className="bg-indigo-500/10 border-b border-indigo-500/25 px-4 py-2 text-xs text-indigo-900 dark:text-indigo-200 flex flex-wrap items-center justify-between gap-2">
      <span>
        You have {localDraftUploadCount} local draft{localDraftUploadCount === 1 ? '' : 's'} created prior to email verification.
      </span>
      <button
        type="button"
        disabled={uploadingLocalDrafts}
        onClick={() => {
          void uploadLocalDraftsToCloud().catch((err) => {
            notify(err instanceof Error ? err.message : 'Upload failed.', 'error');
          });
        }}
        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-indigo-600 text-white hover:bg-indigo-500 font-medium whitespace-nowrap disabled:opacity-50"
      >
        {uploadingLocalDrafts ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CloudUpload className="w-3.5 h-3.5" />}
        <span>Upload to Cloud</span>
      </button>
    </div>
  );
}

export function ConflictResolutionModal({
  projectId,
  onClose,
}: {
  projectId: string | null;
  onClose: () => void;
}) {
  const { projects, getSyncInfo, resolveProjectConflict } = useProjects();
  const { notify } = useToast();
  const [busyChoice, setBusyChoice] = useState<'keep_local' | 'use_cloud' | 'keep_both' | null>(null);

  if (!projectId) return null;
  const project = projects.find((p) => p.id === projectId);
  const info = getSyncInfo(projectId);
  const conflict = info.conflict;
  if (!project || !conflict) return null;

  const isLegacyProtected = conflict.reason === 'legacy_richer_local';

  const handleResolve = async (choice: 'keep_local' | 'use_cloud' | 'keep_both') => {
    setBusyChoice(choice);
    try {
      await resolveProjectConflict(projectId, choice);
      onClose();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not resolve conflict.', 'error');
    } finally {
      setBusyChoice(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="conflict-modal-title"
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="conflict-modal-title" className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
              <span>{isLegacyProtected ? 'Protect Richer Local Draft' : 'Sync Conflict Detected'}</span>
            </h2>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {isLegacyProtected
                ? `Your local draft for "${project.title}" holds more text or metadata than the stored cloud copy (for example after an older truncated sync). Choose which copy to keep.`
                : `"${project.title}" was updated in the cloud while this browser had unsaved local edits. Choose how to proceed so no writing is lost.`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close conflict dialog"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid sm:grid-cols-2 gap-3 text-xs">
          <div className="p-3.5 rounded-xl border border-indigo-500/30 bg-indigo-500/5 space-y-1">
            <div className="font-semibold text-slate-900 dark:text-white">This Browser Draft</div>
            <div className="font-mono-num text-indigo-600 dark:text-indigo-400">{conflict.localSummary}</div>
            <div className="text-[11px] text-slate-500">
              {conflict.localUpdatedAt ? `Updated ${new Date(conflict.localUpdatedAt).toLocaleString()}` : 'Active in workspace'}
            </div>
          </div>
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] space-y-1">
            <div className="font-semibold text-slate-900 dark:text-white">Cloud Version</div>
            <div className="font-mono-num text-slate-700 dark:text-slate-300">{conflict.cloudSummary}</div>
            <div className="text-[11px] text-slate-500">Stored in Firestore</div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
          <button
            type="button"
            disabled={busyChoice !== null}
            onClick={() => void handleResolve('keep_local')}
            className="flex-1 px-3.5 py-2.5 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {busyChoice === 'keep_local' ? 'Updating Cloud...' : 'Keep Local & Overwrite Cloud'}
          </button>
          <button
            type="button"
            disabled={busyChoice !== null}
            onClick={() => void handleResolve('keep_both')}
            className="flex-1 px-3.5 py-2.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-50"
          >
            {busyChoice === 'keep_both' ? 'Saving Both...' : 'Keep Both Copies'}
          </button>
          <button
            type="button"
            disabled={busyChoice !== null}
            onClick={() => void handleResolve('use_cloud')}
            className="px-3.5 py-2.5 text-xs font-medium rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 disabled:opacity-50"
          >
            {busyChoice === 'use_cloud' ? 'Restoring...' : 'Use Cloud'}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ProjectVersionsModal({
  project,
  onClose,
}: {
  project: StoryProject | null;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const { restoreProjectVersion } = useProjects();
  const { confirm, notify } = useToast();
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [loading, setLoading] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  useEffect(() => {
    if (!project || !user || !user.emailVerified || project.id.startsWith('local_')) {
      setVersions([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void listProjectVersions(project.id, user.uid)
      .then((list) => {
        if (!cancelled) setVersions(list);
      })
      .catch((err) => {
        if (!cancelled) notify(err instanceof Error ? err.message : 'Could not load snapshots.', 'error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project, user, notify]);

  if (!project) return null;

  const handleRestore = async (ver: ProjectVersion) => {
    const ok = await confirm({
      title: `Restore snapshot v${ver.versionNumber}?`,
      message: `"${ver.title}" will be restored cleanly (including all chapters, metadata, and scenes).`,
      confirmLabel: 'Restore Snapshot',
    });
    if (!ok) return;
    setRestoringId(ver.id);
    try {
      await restoreProjectVersion(project.id, ver);
      onClose();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Restore failed.', 'error');
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="versions-modal-title"
    >
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-4 shadow-2xl max-h-[85vh] flex flex-col">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="versions-modal-title" className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <History className="w-4 h-4 text-indigo-500" />
              <span>Snapshot History — {project.title}</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Snapshots are created whenever you press Save. Restoring preserves every chapter and scene.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close snapshots"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
          {project.id.startsWith('local_') ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              Cloud snapshots become available once your email is verified and this draft is uploaded to Cloud.
            </p>
          ) : loading ? (
            <div className="py-8 flex items-center justify-center text-xs text-slate-500 gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading snapshots...
            </div>
          ) : versions.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              No manual snapshots recorded yet. Click Save in the top bar to capture a snapshot.
            </p>
          ) : (
            versions.map((ver) => (
              <div
                key={ver.id}
                className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                    v{ver.versionNumber} — {ver.title}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                    {ver.note || 'Manual snapshot'}
                    {ver.bookSchemaVersion === 2 ? ' · Full Book Snapshot' : ` · ${(ver.scenes || []).length} scenes`}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={restoringId === ver.id}
                  onClick={() => void handleRestore(ver)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg border border-indigo-500/40 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/10 whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {restoringId === ver.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RotateCcw className="w-3.5 h-3.5" />
                  )}
                  <span>Restore</span>
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
