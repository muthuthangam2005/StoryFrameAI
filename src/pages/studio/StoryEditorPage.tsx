import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BookOpen,
  Clapperboard,
  Copy,
  Download,
  History,
  Loader2,
  PlusCircle,
  RotateCcw,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { StudioLayout } from '../../components/StudioLayout';
import { AppendScenesModal } from '../../components/AppendScenesModal';
import { ModelSelectWithQuota } from '../../components/ModelSelectWithQuota';
import { useAuth } from '../../context/AuthContext';
import { useProjects } from '../../context/ProjectContext';
import { useToast } from '../../context/ToastContext';
import { makeModelKey, parseModelKey, useProviderData } from '../../hooks/useProviderData';
import { apiRequest } from '../../lib/apiClient';
import { exportStoryAsDocx, exportStoryAsPdf, exportStoryAsTxt } from '../../lib/exporters';
import { listProjectVersions } from '../../lib/projectService';
import { VIDEO_MAX_SCENES } from '../../../shared/studioLimits';
import type { ProjectVersion, QuotaSnapshot } from '../../types/storyframe';

export function StoryEditorPage() {
  const { user } = useAuth();
  const { activeProject, projects, setActiveProject, updateActiveProject, saveNow, createEmptyProject } =
    useProjects();
  const { confirm, notify } = useToast();
  const {
    providers,
    models,
    vaultStatuses,
    usageSnapshots,
    updateVaultStatus,
    updateQuotaSnapshot,
  } = useProviderData();
  const [refineModelKey, setRefineModelKey] = useState(makeModelKey('gemini', 'gemini-3.5-flash-lite'));

  const [refiningField, setRefiningField] = useState<string | null>(null);
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [showAppendModal, setShowAppendModal] = useState(false);

  useEffect(() => {
    if (!activeProject || !user?.emailVerified || activeProject.id.startsWith('local_')) {
      setVersions([]);
      return;
    }
    setLoadingVersions(true);
    void listProjectVersions(activeProject.id, user.uid)
      .then((list) => setVersions(list))
      .catch(() => setVersions([]))
      .finally(() => setLoadingVersions(false));
  }, [activeProject?.id, activeProject?.version, user]);

  if (!activeProject) {
    return (
      <StudioLayout title="Story Editor">
        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-8 text-center max-w-lg mx-auto">
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">No Active Story Selected</h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            Create a new blank story, generate one with AI, or select an existing project.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => void createEmptyProject('story', 'New Story Draft')}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-indigo-600 text-white"
            >
              Start Blank Draft
            </button>
            <Link
              to="/app/create"
              className="px-4 py-2 text-sm font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D]"
            >
              AI Story Generator
            </Link>
          </div>
          {projects.length > 0 && (
            <div className="mt-6 text-left border-t border-slate-200 dark:border-[#242B3D] pt-4">
              <div className="text-xs font-medium text-slate-500 mb-2">Recent drafts</div>
              <div className="space-y-1.5">
                {projects.slice(0, 4).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setActiveProject(p)}
                    className="w-full text-left px-3 py-2 text-sm rounded-lg hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                  >
                    {p.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </StudioLayout>
    );
  }

  const handleRefine = async (
    field: 'summary' | 'beginning' | 'mainEvents' | 'climax' | 'ending' | 'storyBody',
    action: 'regenerate' | 'expand' | 'shorten' | 'polish',
  ) => {
    const currentText = activeProject[field] || '';
    if (!currentText.trim()) {
      notify('Add some text to this section first before refining.', 'info');
      return;
    }
    setRefiningField(`${field}-${action}`);
    try {
      const { provider, modelId } = parseModelKey(refineModelKey);
      const res = await apiRequest<{ text: string; quota?: QuotaSnapshot }>('/api/ai/refine', {
        method: 'POST',
        body: {
          action,
          sectionName: field,
          currentText,
          contextSummary: activeProject.summary || activeProject.title,
          language: activeProject.language || 'English',
          tone: activeProject.tone || 'Balanced',
          provider,
          model: modelId,
        },
      });
      updateQuotaSnapshot(res.quota);
      updateActiveProject((prev) => ({ ...prev, [field]: res.text }), true);
      notify(`Updated ${field} (${action}).`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Refinement failed.', 'error');
    } finally {
      setRefiningField(null);
    }
  };

  const handleCopy = async () => {
    const text = `${activeProject.title}\n\n${activeProject.summary}\n\n${activeProject.storyBody || ''}`;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable in this browser context.');
      }
      await navigator.clipboard.writeText(text);
      notify('Story copied to clipboard.', 'success');
    } catch {
      notify('Clipboard access is blocked here. Use TXT export to download the full story.', 'error');
    }
  };

  const handleRestoreVersion = async (ver: ProjectVersion) => {
    const ok = await confirm({
      title: `Restore snapshot v${ver.versionNumber}?`,
      message: 'This replaces the current title, summary, manuscript, and scenes with the selected version.',
      confirmLabel: 'Restore Version',
    });
    if (!ok) return;
    updateActiveProject(
      (prev) => ({
        ...prev,
        title: ver.title,
        summary: ver.summary ?? prev.summary,
        storyBody: ver.storyBody ?? prev.storyBody,
        scenes: ver.scenes ?? prev.scenes,
      }),
      true,
    );
    notify(`Restored snapshot v${ver.versionNumber}.`, 'success');
  };

  const rightPanel = (
    <div className="space-y-6">
      <div>
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Export Story</h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Filename: {activeProject.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28) || 'story'}
        </p>
        <div className="mt-3 grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => exportStoryAsTxt(activeProject)}
            className="px-2.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] flex items-center justify-center gap-1"
          >
            <Download className="w-3.5 h-3.5" />
            TXT
          </button>
          <button
            type="button"
            onClick={() => void exportStoryAsPdf(activeProject)}
            className="px-2.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] flex items-center justify-center gap-1"
          >
            <Download className="w-3.5 h-3.5" />
            PDF
          </button>
          <button
            type="button"
            onClick={() => void exportStoryAsDocx(activeProject)}
            className="px-2.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] flex items-center justify-center gap-1"
          >
            <Download className="w-3.5 h-3.5" />
            DOCX
          </button>
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="mt-2 w-full px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] flex items-center justify-center gap-1.5"
        >
          <Copy className="w-3.5 h-3.5" />
          Copy Full Story Text
        </button>
      </div>

      <div className="border-t border-slate-200 dark:border-[#242B3D] pt-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Next Studio Steps</h2>
          <span className="text-xs font-mono-num text-slate-500 dark:text-slate-400">
            {activeProject.scenes?.length || 0}/{VIDEO_MAX_SCENES} scenes
          </span>
        </div>
        <div className="mt-3 space-y-2">
          {(activeProject.scenes?.length || 0) < VIDEO_MAX_SCENES && (
            <button
              type="button"
              onClick={() => setShowAppendModal(true)}
              className="w-full flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg border border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-cyan-300 hover:bg-indigo-600 hover:text-white transition-colors"
            >
              <PlusCircle className="w-3.5 h-3.5" />
              Generate More Scenes (+ up to {VIDEO_MAX_SCENES})
            </button>
          )}
          <Link
            to="/app/storyboard"
            className="flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg bg-slate-100 dark:bg-[#1C2232] text-slate-800 dark:text-slate-100 hover:bg-indigo-600 hover:text-white transition-colors"
          >
            <Clapperboard className="w-3.5 h-3.5" />
            Open Storyboard ({activeProject.scenes?.length || 0}/{VIDEO_MAX_SCENES} scenes)
          </Link>
          <Link
            to="/app/comic"
            className="flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg bg-slate-100 dark:bg-[#1C2232] text-slate-800 dark:text-slate-100 hover:bg-indigo-600 hover:text-white transition-colors"
          >
            <BookOpen className="w-3.5 h-3.5" />
            Convert to Comic Book
          </Link>
          <Link
            to="/app/audio"
            className="flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg bg-slate-100 dark:bg-[#1C2232] text-slate-800 dark:text-slate-100 hover:bg-indigo-600 hover:text-white transition-colors"
          >
            <Volume2 className="w-3.5 h-3.5" />
            Narrate in Text-to-Audio
          </Link>
        </div>
      </div>

      <div className="border-t border-slate-200 dark:border-[#242B3D] pt-5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
            <History className="w-3.5 h-3.5" />
            Version Snapshots
          </h2>
          <button
            type="button"
            onClick={() => void saveNow(`Saved at ${new Date().toLocaleTimeString()}`)}
            className="text-xs text-blue-600 dark:text-cyan-400 hover:underline"
          >
            Save Version
          </button>
        </div>
        <div className="mt-3 space-y-2 max-h-60 overflow-y-auto">
          {loadingVersions ? (
            <p className="text-xs text-slate-500">Loading versions...</p>
          ) : versions.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Click Save Version to create a restore point.
            </p>
          ) : (
            versions.map((v) => (
              <div
                key={v.id}
                className="p-2.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono-num font-semibold">v{v.versionNumber}</span>
                  <button
                    type="button"
                    onClick={() => void handleRestoreVersion(v)}
                    className="inline-flex items-center gap-1 text-blue-600 dark:text-cyan-400 hover:underline"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Restore
                  </button>
                </div>
                <div className="mt-1 text-slate-600 dark:text-slate-300 truncate">{v.note || v.title}</div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );

  return (
    <StudioLayout title="Story Editor" rightPanel={rightPanel}>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400 font-mono-num">
              {activeProject.style || 'Story'} · {activeProject.wordCount} words · {activeProject.language || 'English'}
              {activeProject.providerMeta?.model ? ` · ${activeProject.providerMeta.model}` : ''}
            </div>
            <input
              value={activeProject.title}
              onChange={(e) => updateActiveProject((p) => ({ ...p, title: e.target.value }))}
              className="mt-1 w-full text-2xl font-bold bg-transparent border-b border-transparent focus:border-indigo-500 focus:outline-none text-slate-900 dark:text-white"
            />
          </div>
          <div className="xl:hidden flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => exportStoryAsTxt(activeProject)}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D]"
            >
              Export TXT
            </button>
            <button
              type="button"
              onClick={() => void exportStoryAsPdf(activeProject)}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D]"
            >
              Export PDF
            </button>
            <button
              type="button"
              onClick={() => void exportStoryAsDocx(activeProject)}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D]"
            >
              Export DOCX
            </button>
          </div>
        </div>

        {/* Refinement Provider & Model */}
        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4">
          <ModelSelectWithQuota
            label="AI Refinement Provider & Model"
            task="text"
            compact
            models={models}
            providers={providers}
            vaultStatuses={vaultStatuses}
            usageSnapshots={usageSnapshots}
            value={refineModelKey}
            onChange={setRefineModelKey}
            onConnected={(status, quota) => {
              updateVaultStatus(status);
              updateQuotaSnapshot(quota);
            }}
          />
        </div>

        {/* Summary */}
        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">Short Summary</label>
            <button
              type="button"
              disabled={Boolean(refiningField)}
              onClick={() => void handleRefine('summary', 'polish')}
              className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-cyan-400 hover:underline"
            >
              {refiningField === 'summary-polish' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
              Polish
            </button>
          </div>
          <textarea
            rows={3}
            value={activeProject.summary}
            onChange={(e) => updateActiveProject((p) => ({ ...p, summary: e.target.value }))}
            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
          />
        </div>

        {/* Full Story Body */}
        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-sm font-semibold text-slate-900 dark:text-white">Full Story Manuscript</label>
            <div className="flex items-center gap-2">
              {(['regenerate', 'expand', 'shorten', 'polish'] as const).map((act) => (
                <button
                  key={act}
                  type="button"
                  disabled={Boolean(refiningField)}
                  onClick={() => void handleRefine('storyBody', act)}
                  className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] capitalize disabled:opacity-50"
                >
                  {refiningField === `storyBody-${act}` ? 'Working...' : act}
                </button>
              ))}
            </div>
          </div>
          <textarea
            rows={14}
            value={activeProject.storyBody || ''}
            onChange={(e) => updateActiveProject((p) => ({ ...p, storyBody: e.target.value }))}
            placeholder="Write or refine your full story here..."
            className="w-full px-4 py-3 text-[15px] leading-relaxed rounded-xl border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
          />
        </div>

        {/* Plot Arc Breakdown */}
        <div className="grid sm:grid-cols-2 gap-4">
          {([
            ['beginning', 'Beginning'],
            ['mainEvents', 'Main Events'],
            ['climax', 'Climax'],
            ['ending', 'Ending'],
          ] as const).map(([key, label]) => (
            <div key={key} className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">{label}</label>
                <button
                  type="button"
                  disabled={Boolean(refiningField)}
                  onClick={() => void handleRefine(key, 'regenerate')}
                  className="text-xs text-blue-600 dark:text-cyan-400 hover:underline"
                >
                  {refiningField === `${key}-regenerate` ? 'Rewriting...' : 'Regenerate'}
                </button>
              </div>
              <textarea
                rows={4}
                value={activeProject[key] || ''}
                onChange={(e) => updateActiveProject((p) => ({ ...p, [key]: e.target.value }))}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
              />
            </div>
          ))}
        </div>
      </div>

      {showAppendModal && (
        <AppendScenesModal
          project={activeProject}
          onClose={() => setShowAppendModal(false)}
          onAppended={(newScenes, storyContinuation) => {
            updateActiveProject(
              (prev) => ({
                ...prev,
                scenes: [...(prev.scenes || []), ...newScenes].slice(0, VIDEO_MAX_SCENES),
                storyBody: storyContinuation
                  ? `${prev.storyBody ? prev.storyBody + '\n\n' : ''}${storyContinuation}`
                  : prev.storyBody,
              }),
              true,
            );
            notify(`Appended ${newScenes.length} continuation scene(s) safely.`, 'success');
          }}
          onError={(msg) => notify(msg, 'error')}
        />
      )}
    </StudioLayout>
  );
}
