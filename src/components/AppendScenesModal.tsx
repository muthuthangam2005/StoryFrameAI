import React, { useState } from 'react';
import { Loader2, PlusCircle, Sparkles, X } from 'lucide-react';
import { VIDEO_MAX_SCENES } from '../../shared/studioLimits';
import { ModelSelectWithQuota } from './ModelSelectWithQuota';
import { makeModelKey, parseModelKey, useProviderData } from '../hooks/useProviderData';
import { apiRequest } from '../lib/apiClient';
import { renumberScenes } from '../lib/videoPipeline';
import type { ProviderId, QuotaSnapshot, SceneItem, StoryProject } from '../types/storyframe';

interface AppendScenesModalProps {
  project: StoryProject;
  onClose: () => void;
  onAppended: (newScenes: SceneItem[], storyContinuation: string) => void;
  onError: (msg: string) => void;
}

export function AppendScenesModal({
  project,
  onClose,
  onAppended,
  onError,
}: AppendScenesModalProps) {
  const existingScenes = project.scenes || [];
  const remainingSlots = Math.max(0, VIDEO_MAX_SCENES - existingScenes.length);
  const [additionalCount, setAdditionalCount] = useState(
    Math.min(Math.max(1, remainingSlots), 6),
  );
  const [direction, setDirection] = useState('');
  const [modelKey, setModelKey] = useState(() =>
    project.providerMeta?.provider && project.providerMeta?.model
      ? makeModelKey(project.providerMeta.provider as ProviderId, project.providerMeta.model)
      : makeModelKey('gemini', 'gemini-helium'),
  );
  const [running, setRunning] = useState(false);

  const {
    providers,
    models,
    vaultStatuses,
    usageSnapshots,
    updateVaultStatus,
    updateQuotaSnapshot,
  } = useProviderData();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (remainingSlots <= 0 || running) return;
    const clampedCount = Math.max(1, Math.min(remainingSlots, Math.round(additionalCount)));
    setRunning(true);
    try {
      const { provider, modelId } = parseModelKey(modelKey);
      const res = await apiRequest<{
        scenes: Array<Omit<SceneItem, 'id'>>;
        storyContinuation: string;
        quota?: QuotaSnapshot;
      }>('/api/ai/story/append', {
        method: 'POST',
        body: {
          title: (project.title || 'Untitled Story').slice(0, 200),
          summary: (project.summary || '').slice(0, 2000),
          characters: (project.characters || []).slice(0, 20).map((c) => ({
            name: (c.name || 'Character').slice(0, 100),
            role: (c.role || 'Supporting').slice(0, 120),
            visualDescription: (c.visualDescription || '').slice(0, 500),
          })),
          beginning: (project.beginning || '').slice(0, 8000) || undefined,
          mainEvents: (project.mainEvents || '').slice(0, 16000) || undefined,
          climax: (project.climax || '').slice(0, 8000) || undefined,
          ending: (project.ending || '').slice(0, 8000) || undefined,
          existingScenes: existingScenes.slice(0, VIDEO_MAX_SCENES - 1).map((s, idx) => ({
            sceneNumber: s.sceneNumber || idx + 1,
            title: (s.title || `Scene ${idx + 1}`).slice(0, 200),
            location: (s.location || '').slice(0, 500) || undefined,
            description: (s.description || '').slice(0, 3000) || undefined,
            narration: (s.narration || '').slice(0, 8000) || undefined,
          })),
          additionalCount: clampedCount,
          direction: direction.trim().slice(0, 1500) || undefined,
          style: (project.style || 'Adventure').slice(0, 120),
          tone: (project.tone || 'Vivid & Engaging').slice(0, 120),
          audience: (project.audience || 'General').slice(0, 120),
          language: (project.language || 'English').slice(0, 64),
          narrationStyle: 'Storyteller',
          provider,
          model: modelId,
        },
      });
      updateQuotaSnapshot(res.quota);

      const stamp = Date.now();
      const created: SceneItem[] = renumberScenes([
        ...existingScenes,
        ...res.scenes.map((s, idx) => ({
          ...s,
          id: `sc_${stamp}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
          includeInVideo: true,
        })),
      ]).slice(existingScenes.length);

      onAppended(created, res.storyContinuation || '');
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to append continuation scenes.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Generate additional scenes"
      onClick={() => !running && onClose()}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-[#242B3D]">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <PlusCircle className="w-4 h-4 text-indigo-500" />
              <span>Generate Additional Scenes</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
              Currently {existingScenes.length}/{VIDEO_MAX_SCENES} scenes · Existing frames, art, and audio stay untouched.
            </p>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
          {remainingSlots <= 0 ? (
            <div className="p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200">
              This project already has {VIDEO_MAX_SCENES}/{VIDEO_MAX_SCENES} scenes (maximum capacity). Delete an unused scene first to generate new ones.
            </div>
          ) : (
            <>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Scenes to Append
                  </label>
                  <span className="text-xs font-mono-num text-indigo-600 dark:text-cyan-400">
                    +{additionalCount} (New total: {existingScenes.length + additionalCount}/{VIDEO_MAX_SCENES})
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={1}
                    max={remainingSlots}
                    value={additionalCount}
                    onChange={(e) => setAdditionalCount(Number(e.target.value))}
                    className="flex-1 accent-indigo-600"
                  />
                  <input
                    type="number"
                    min={1}
                    max={remainingSlots}
                    value={additionalCount}
                    onChange={(e) =>
                      setAdditionalCount(
                        Math.max(1, Math.min(remainingSlots, Math.round(Number(e.target.value) || 1))),
                      )
                    }
                    className="w-20 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] font-mono-num text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1">
                  Continuation Direction (Optional)
                </label>
                <textarea
                  rows={3}
                  value={direction}
                  onChange={(e) => setDirection(e.target.value)}
                  placeholder="Describe what happens next, new twists, dialogue beats, or pacing instructions..."
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                />
              </div>

              <ModelSelectWithQuota
                label="Story Continuation Model"
                task="text"
                compact
                models={models}
                providers={providers}
                vaultStatuses={vaultStatuses}
                usageSnapshots={usageSnapshots}
                value={modelKey}
                onChange={setModelKey}
                onConnected={(status, quota) => {
                  updateVaultStatus(status);
                  updateQuotaSnapshot(quota);
                }}
              />

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#242B3D]">
                <button
                  type="button"
                  disabled={running}
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1C2232] disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={running}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
                >
                  {running ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Generating {additionalCount} scene{additionalCount > 1 ? 's' : ''}...
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      Generate & Append
                    </>
                  )}
                </button>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}
