import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Copy,
  Film,
  GripVertical,
  Image as ImageIcon,
  Images,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  PlusCircle,
  RefreshCw,
  Search,
  Shuffle,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Upload,
  UserPlus,
  Volume2,
  X,
} from 'lucide-react';
import { StudioLayout } from '../../components/StudioLayout';
import { AppendScenesModal } from '../../components/AppendScenesModal';
import { VideoStepSwitcher } from '../../components/VideoStepSwitcher';
import { ModelSelectWithQuota } from '../../components/ModelSelectWithQuota';
import { AiHordeRecoveryCard, formatHordePhaseLabel } from '../../components/AiHordeRecoveryCard';
import {
  ImageCropAdjustModal,
  validateImageUploadFile,
  type CroppedImageResult,
} from '../../components/ImageCropAdjustModal';
import { useProjects } from '../../context/ProjectContext';
import { useToast } from '../../context/ToastContext';
import { makeModelKey, parseModelKey, useProviderData } from '../../hooks/useProviderData';
import { apiRequest } from '../../lib/apiClient';
import {
  AI_HORDE_FREE_RETRY_PRESET,
  AiHordeClientError,
  FREE_DEFAULT_SAMPLER,
  FREE_DEFAULT_STEPS,
  buildConsistentScenePrompt,
  fetchAiHordeQuota,
  generateImageWithAiHorde,
  type AiHordeJobPhase,
  type AiHordeQuotaInfo,
  type AiHordeSuggestedConfig,
} from '../../lib/aiHordeClient';
import {
  StockImageSearchPanel,
  type SelectedStockImagePayload,
} from '../../components/StockImageSearchPanel';
import { StockImageAttributionBadge } from '../../components/StockImageAttributionBadge';
import { extractVisualSearchQuery } from '../../lib/stockImageClient';
import { listMediaForProject, saveMediaAsset, type StoredMediaAsset } from '../../lib/mediaDb';
import {
  formatDurationClock,
  getIncludedScenes,
  isSceneIncluded,
  renumberScenes,
  sanitizeDurationSec,
  shuffleScenes,
} from '../../lib/videoPipeline';
import {
  SCENE_MAX_DURATION_SEC,
  SCENE_MIN_DURATION_SEC,
  VIDEO_MAX_DURATION_SEC,
  VIDEO_MAX_SCENES,
} from '../../../shared/studioLimits';
import type { CharacterItem, QuotaSnapshot, SceneItem } from '../../types/storyframe';

interface PendingCropItem {
  file: File;
  targetSceneId?: string;
}

interface SceneJobStatus {
  phase: AiHordeJobPhase;
  message?: string;
  waitTimeSec?: number | null;
  code?: string;
  requiredKudos?: number;
  suggestedConfig?: AiHordeSuggestedConfig;
}

// Respect AI Horde's anonymous submission rate limit (max 2 requests / sec)
const MAX_CONCURRENT_JOBS = 1;

export function StoryboardStudioPage() {
  const { activeProject, updateActiveProject, createEmptyProject } = useProjects();
  const { confirm, notify } = useToast();
  const {
    providers,
    models,
    vaultStatuses,
    usageSnapshots,
    updateVaultStatus,
    updateQuotaSnapshot,
  } = useProviderData();

  const [mediaMap, setMediaMap] = useState<Record<string, string>>({});
  const [selectedImageModelKey, setSelectedImageModelKey] = useState(
    makeModelKey('aihorde', 'auto'),
  );
  const [showProviderPicker, setShowProviderPicker] = useState(false);
  const [hordeQuota, setHordeQuota] = useState<AiHordeQuotaInfo | null>(null);
  const [sceneJobs, setSceneJobs] = useState<Record<string, SceneJobStatus>>({});
  const [batchRunning, setBatchRunning] = useState(false);
  const sceneAbortRefs = useRef<Record<string, AbortController>>({});
  const batchCancelRef = useRef(false);

  const [refiningSceneId, setRefiningSceneId] = useState<string | null>(null);
  const [dragSceneId, setDragSceneId] = useState<string | null>(null);
  const [dragOverSceneId, setDragOverSceneId] = useState<string | null>(null);
  const [preShuffleOrder, setPreShuffleOrder] = useState<string[] | null>(null);
  const [cropQueue, setCropQueue] = useState<PendingCropItem[]>([]);
  const [cropQueueTotal, setCropQueueTotal] = useState(0);
  const [stockPickerSceneId, setStockPickerSceneId] = useState<string | null>(null);
  const [stockQueryVariant, setStockQueryVariant] = useState(0);
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [bulkSelectedIds, setBulkSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkDurationSec, setBulkDurationSec] = useState(6);
  const [showAppendModal, setShowAppendModal] = useState(false);

  const imageModels = models.filter((m) => m.task === 'image');
  const parsedModel = parseModelKey(selectedImageModelKey);
  const isAiHorde = parsedModel.provider === 'aihorde';

  useEffect(() => {
    void fetchAiHordeQuota()
      .then((q) => setHordeQuota(q))
      .catch(() => {});
    return () => {
      batchCancelRef.current = true;
      Object.values(sceneAbortRefs.current).forEach((c) => c.abort());
    };
  }, []);

  useEffect(() => {
    if (!activeProject) return;
    void listMediaForProject(activeProject.id).then((assets) => {
      const map: Record<string, string> = {};
      for (const a of assets) {
        if (a.kind === 'image') map[a.id] = a.dataUrl;
      }
      setMediaMap(map);
    });
  }, [activeProject?.id]);

  if (!activeProject) {
    return (
      <StudioLayout title="Video — Scenes" domain="video">
        <div className="space-y-6">
          <VideoStepSwitcher group="scenes" />
          <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-8 text-center max-w-lg mx-auto">
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">No Storyboard Active</h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Generate a story first or create a blank storyboard project to arrange scenes and visuals.
          </p>
          <button
            type="button"
            onClick={() => void createEmptyProject('storyboard', 'New Storyboard')}
            className="mt-5 px-4 py-2 text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
          >
            Create Blank Storyboard
          </button>
        </div>
        </div>
      </StudioLayout>
    );
  }

  const scenes = activeProject.scenes || [];
  const includedScenes = getIncludedScenes(scenes);
  const characters = activeProject.characters || [];
  const totalDuration = includedScenes.reduce(
    (acc, s) => acc + sanitizeDurationSec(s.durationSec, 6),
    0,
  );
  const isOverDurationLimit = totalDuration > VIDEO_MAX_DURATION_SEC;

  const missingImageScenes = scenes.filter((s) => !s.mediaAssetId || !mediaMap[s.mediaAssetId]);
  const failedScenes = scenes.filter((s) => sceneJobs[s.id]?.phase === 'failed');
  const bulkSelectedCount = scenes.filter((s) => bulkSelectedIds.has(s.id)).length;

  const toggleBulkSelect = (sceneId: string) => {
    setBulkSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(sceneId)) next.delete(sceneId);
      else next.add(sceneId);
      return next;
    });
  };

  const selectAllBulk = (selectAll: boolean) => {
    setBulkSelectedIds(selectAll ? new Set(scenes.map((s) => s.id)) : new Set());
  };

  const updateScene = (sceneId: string, patch: Partial<SceneItem>) => {
    updateActiveProject((prev) => ({
      ...prev,
      scenes: (prev.scenes || []).map((s) => (s.id === sceneId ? { ...s, ...patch } : s)),
    }));
  };

  const setSceneJob = (sceneId: string, status: SceneJobStatus) => {
    setSceneJobs((prev) => ({ ...prev, [sceneId]: status }));
  };

  const addScene = () => {
    if (scenes.length >= VIDEO_MAX_SCENES) {
      notify(`Maximum ${VIDEO_MAX_SCENES} frames reached. Delete or merge scenes before adding more.`, 'error');
      return;
    }
    const nextNum = scenes.length + 1;
    const newScene: SceneItem = {
      id: `sc_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      sceneNumber: nextNum,
      title: `Scene ${nextNum}`,
      description: 'Describe the action and visual beat.',
      characters: characters.slice(0, 2).map((c) => c.name),
      location: 'Main Setting',
      cameraAngle: 'Medium wide shot',
      visualComposition: 'Balanced rule-of-thirds framing',
      dialogue: '',
      narration: '',
      imagePrompt: 'Atmospheric scene illustration matching project style',
      durationSec: 6,
      includeInVideo: true,
    };
    updateActiveProject((prev) => ({ ...prev, scenes: [...(prev.scenes || []), newScene] }), true);
    notify(`Added Scene ${nextNum} (${nextNum}/${VIDEO_MAX_SCENES}).`, 'success');
  };

  const duplicateScene = (sceneId: string) => {
    if (scenes.length >= VIDEO_MAX_SCENES) {
      notify(`Cannot duplicate: maximum ${VIDEO_MAX_SCENES} frames reached.`, 'error');
      return;
    }
    const idx = scenes.findIndex((s) => s.id === sceneId);
    if (idx < 0) return;
    const source = scenes[idx];
    const clone: SceneItem = {
      ...source,
      id: `sc_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      title: `${source.title} (Copy)`.slice(0, 120),
    };
    const next = [...scenes];
    next.splice(idx + 1, 0, clone);
    updateActiveProject((prev) => ({ ...prev, scenes: renumberScenes(next) }), true);
    notify(`Duplicated Scene ${source.sceneNumber}.`, 'success');
  };

  const applyBulkInclude = (include: boolean) => {
    if (!bulkSelectedIds.size) return;
    updateActiveProject(
      (prev) => ({
        ...prev,
        scenes: (prev.scenes || []).map((s) =>
          bulkSelectedIds.has(s.id) ? { ...s, includeInVideo: include } : s,
        ),
      }),
      true,
    );
    notify(`${include ? 'Included' : 'Excluded'} ${bulkSelectedCount} selected frame(s).`, 'success');
  };

  const applyBulkDuration = () => {
    if (!bulkSelectedIds.size) return;
    const clamped = sanitizeDurationSec(bulkDurationSec, 6);
    updateActiveProject(
      (prev) => ({
        ...prev,
        scenes: (prev.scenes || []).map((s) =>
          bulkSelectedIds.has(s.id) ? { ...s, durationSec: clamped } : s,
        ),
      }),
      true,
    );
    notify(`Set ${clamped}s duration on ${bulkSelectedCount} frame(s).`, 'success');
  };

  const deleteBulkSelected = async () => {
    if (!bulkSelectedCount) return;
    const ok = await confirm({
      title: `Delete ${bulkSelectedCount} selected frame(s)?`,
      message: 'Selected scene cards will be removed from the storyboard and video timeline.',
      confirmLabel: 'Delete Selected',
      destructive: true,
    });
    if (!ok) return;
    for (const id of bulkSelectedIds) {
      sceneAbortRefs.current[id]?.abort();
    }
    const filtered = renumberScenes(scenes.filter((s) => !bulkSelectedIds.has(s.id)));
    updateActiveProject((prev) => ({ ...prev, scenes: filtered }), true);
    setBulkSelectedIds(new Set());
    notify(`Deleted ${bulkSelectedCount} selected frame(s).`, 'info');
  };

  const handleAddImageFrames = (files: FileList | null) => {
    if (!files || !files.length) return;
    const remainingSlots = Math.max(0, VIDEO_MAX_SCENES - scenes.length);
    if (remainingSlots <= 0) {
      notify(`Maximum ${VIDEO_MAX_SCENES} frames reached.`, 'error');
      return;
    }
    const valid: PendingCropItem[] = [];
    for (const f of Array.from(files)) {
      if (valid.length >= remainingSlots) {
        notify(`Only ${remainingSlots} frame slot(s) remaining (max ${VIDEO_MAX_SCENES}). Extra files were skipped.`, 'info');
        break;
      }
      const err = validateImageUploadFile(f);
      if (err) {
        notify(`${f.name}: ${err}`, 'error');
      } else {
        valid.push({ file: f });
      }
    }
    if (!valid.length) return;
    setCropQueue(valid);
    setCropQueueTotal(valid.length);
  };

  const moveScene = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= scenes.length) return;
    const copy = [...scenes];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    updateActiveProject((prev) => ({ ...prev, scenes: renumberScenes(copy) }), true);
  };

  const reorderByDrop = (fromId: string, toId: string) => {
    if (!fromId || !toId || fromId === toId) return;
    const fromIdx = scenes.findIndex((s) => s.id === fromId);
    const toIdx = scenes.findIndex((s) => s.id === toId);
    if (fromIdx < 0 || toIdx < 0) return;
    const copy = [...scenes];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved);
    updateActiveProject((prev) => ({ ...prev, scenes: renumberScenes(copy) }), true);
  };

  const handleShuffleScenes = () => {
    if (scenes.length < 2) return;
    setPreShuffleOrder(scenes.map((s) => s.id));
    updateActiveProject((prev) => ({ ...prev, scenes: shuffleScenes(prev.scenes || []) }), true);
    notify('Shuffled scene order. Click "Undo Shuffle" to restore.', 'info');
  };

  const handleUndoShuffle = () => {
    if (!preShuffleOrder) return;
    const byId = new Map(scenes.map((s) => [s.id, s]));
    const restored: SceneItem[] = [];
    for (const id of preShuffleOrder) {
      const match = byId.get(id);
      if (match) {
        restored.push(match);
        byId.delete(id);
      }
    }
    for (const leftover of byId.values()) restored.push(leftover);
    updateActiveProject((prev) => ({ ...prev, scenes: renumberScenes(restored) }), true);
    setPreShuffleOrder(null);
    notify('Restored scene order.', 'success');
  };

  const setAllIncluded = (include: boolean) => {
    updateActiveProject(
      (prev) => ({
        ...prev,
        scenes: (prev.scenes || []).map((s) => ({ ...s, includeInVideo: include })),
      }),
      true,
    );
  };

  const removeScene = async (sceneId: string) => {
    const ok = await confirm({
      title: 'Delete scene?',
      message: 'This scene card will be removed from the storyboard and video timeline.',
      confirmLabel: 'Delete Scene',
      destructive: true,
    });
    if (!ok) return;
    sceneAbortRefs.current[sceneId]?.abort();
    const filtered = scenes
      .filter((s) => s.id !== sceneId)
      .map((s, idx) => ({ ...s, sceneNumber: idx + 1 }));
    updateActiveProject((prev) => ({ ...prev, scenes: filtered }), true);
  };

  const handleUploadSceneImage = (sceneId: string, file: File) => {
    const err = validateImageUploadFile(file);
    if (err) {
      notify(err, 'error');
      return;
    }
    setCropQueue([{ file, targetSceneId: sceneId }]);
    setCropQueueTotal(1);
  };

  const advanceCropQueue = () => {
    setCropQueue((prev) => {
      const next = prev.slice(1);
      if (!next.length) setCropQueueTotal(0);
      return next;
    });
  };

  const handleApplyCroppedImage = async (result: CroppedImageResult) => {
    const current = cropQueue[0];
    if (!current) return;

    if (current.targetSceneId) {
      const sceneId = current.targetSceneId;
      const assetId = `img_${activeProject.id}_${sceneId}`;
      const asset: StoredMediaAsset = {
        id: assetId,
        projectId: activeProject.id,
        kind: 'image',
        mimeType: result.mimeType,
        name: result.name,
        dataUrl: result.dataUrl,
        createdAt: new Date().toISOString(),
      };
      await saveMediaAsset(asset);
      setMediaMap((prev) => ({ ...prev, [assetId]: result.dataUrl }));
      updateScene(sceneId, { mediaAssetId: assetId });
      setSceneJob(sceneId, { phase: 'completed', message: 'Uploaded image applied.' });
      notify(`Scene image applied (${result.width}×${result.height}px).`, 'success');
    } else {
      const sceneId = `sc_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      const assetId = `img_${activeProject.id}_${sceneId}`;
      await saveMediaAsset({
        id: assetId,
        projectId: activeProject.id,
        kind: 'image',
        mimeType: result.mimeType,
        name: result.name,
        dataUrl: result.dataUrl,
        createdAt: new Date().toISOString(),
      });
      const stem = result.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
      setMediaMap((prev) => ({ ...prev, [assetId]: result.dataUrl }));
      updateActiveProject(
        (prev) => {
          const prevScenes = prev.scenes || [];
          const newScene: SceneItem = {
            id: sceneId,
            sceneNumber: prevScenes.length + 1,
            title: stem || `Frame ${prevScenes.length + 1}`,
            description: '',
            characters: [],
            location: '',
            cameraAngle: '',
            visualComposition: '',
            dialogue: '',
            narration: '',
            imagePrompt: '',
            mediaAssetId: assetId,
            durationSec: 5,
            includeInVideo: true,
          };
          return { ...prev, scenes: renumberScenes([...prevScenes, newScene]) };
        },
        true,
      );
      notify(`Frame added (${result.width}×${result.height}px).`, 'success');
    }

    advanceCropQueue();
  };

  const generateSingleSceneArt = async (
    scene: SceneItem,
    silent = false,
    overrideConfig?: AiHordeSuggestedConfig,
  ): Promise<boolean> => {
    const basePrompt =
      scene.imagePrompt?.trim() ||
      scene.description?.trim() ||
      scene.narration?.trim() ||
      scene.title;

    const sceneChars = characters.filter(
      (c) => scene.characters.length === 0 || scene.characters.includes(c.name),
    );
    const fullPrompt = buildConsistentScenePrompt(
      basePrompt,
      activeProject.style || 'Editorial Illustration',
      sceneChars,
    );

    const controller = new AbortController();
    sceneAbortRefs.current[scene.id] = controller;

    if (isAiHorde) {
      setSceneJob(scene.id, { phase: 'submitting', message: 'Submitting to AI Horde...' });
      try {
        const result = await generateImageWithAiHorde({
          prompt: fullPrompt,
          style: activeProject.style || 'Editorial Illustration',
          aspectRatio: overrideConfig?.aspectRatio || '16:9',
          ...(overrideConfig ? { width: overrideConfig.width, height: overrideConfig.height } : {}),
          model: overrideConfig?.model || parsedModel.modelId || 'auto',
          steps: overrideConfig?.steps ?? FREE_DEFAULT_STEPS,
          samplerName: overrideConfig?.samplerName ?? FREE_DEFAULT_SAMPLER,
          allowDowngrade: overrideConfig?.allowDowngrade ?? true,
          signal: controller.signal,
          onProgress: (upd) => {
            if (upd.quota) setHordeQuota(upd.quota);
            setSceneJob(scene.id, {
              phase: upd.phase,
              message: upd.message,
              waitTimeSec: upd.waitTimeSec,
            });
          },
        });
        setHordeQuota(result.quota);
        const assetId = `img_${activeProject.id}_${scene.id}`;
        await saveMediaAsset({
          id: assetId,
          projectId: activeProject.id,
          kind: 'image',
          mimeType: result.mimeType,
          name: `${scene.title}.webp`,
          dataUrl: result.dataUrl,
          createdAt: new Date().toISOString(),
        });
        setMediaMap((prev) => ({ ...prev, [assetId]: result.dataUrl }));
        updateScene(scene.id, { mediaAssetId: assetId });
        setSceneJob(scene.id, { phase: 'completed', message: `Completed (${result.model})` });
        if (!silent) notify(`Generated art for Scene ${scene.sceneNumber}.`, 'success');
        return true;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          setSceneJob(scene.id, { phase: 'cancelled', message: 'Cancelled' });
          return false;
        }
        if (err instanceof AiHordeClientError) {
          const isUnavailable = err.code === 'NO_WORKERS';
          setSceneJob(scene.id, {
            phase: isUnavailable ? 'unavailable' : 'failed',
            message: err.message,
            code: err.code,
            requiredKudos: err.requiredKudos,
            suggestedConfig: err.suggestedConfig,
          });
          if (!silent) notify(`Scene ${scene.sceneNumber}: ${err.message}`, 'error');
          return false;
        }
        const msg = err instanceof Error ? err.message : 'Generation failed.';
        setSceneJob(scene.id, { phase: 'failed', message: msg });
        if (!silent) notify(`Scene ${scene.sceneNumber}: ${msg}`, 'error');
        return false;
      } finally {
        delete sceneAbortRefs.current[scene.id];
      }
    }

    // Optional BYOK image provider
    const modelMeta = imageModels.find(
      (m) => m.provider === parsedModel.provider && m.id === parsedModel.modelId,
    );
    setSceneJob(scene.id, { phase: 'generating', message: `Generating via ${parsedModel.provider}...` });
    try {
      const res = await apiRequest<{
        dataUrl: string;
        provider: string;
        model: string;
        quota?: QuotaSnapshot;
      }>('/api/ai/image', {
        method: 'POST',
        body: {
          prompt: fullPrompt,
          style: activeProject.style || 'Editorial Illustration',
          aspectRatio: '16:9',
          provider: modelMeta?.provider || parsedModel.provider,
          model: modelMeta?.id || parsedModel.modelId,
        },
        signal: controller.signal,
      });
      updateQuotaSnapshot(res.quota);
      const assetId = `img_${activeProject.id}_${scene.id}`;
      await saveMediaAsset({
        id: assetId,
        projectId: activeProject.id,
        kind: 'image',
        mimeType: 'image/png',
        name: `${scene.title}.png`,
        dataUrl: res.dataUrl,
        createdAt: new Date().toISOString(),
      });
      setMediaMap((prev) => ({ ...prev, [assetId]: res.dataUrl }));
      updateScene(scene.id, { mediaAssetId: assetId });
      setSceneJob(scene.id, { phase: 'completed', message: `Saved (${res.model})` });
      if (!silent) notify(`Scene ${scene.sceneNumber} art generated.`, 'success');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Image generation failed.';
      setSceneJob(scene.id, { phase: 'failed', message: msg });
      if (!silent) notify(`Scene ${scene.sceneNumber}: ${msg}`, 'error');
      return false;
    } finally {
      delete sceneAbortRefs.current[scene.id];
    }
  };

  const runBatchScenes = async (targetScenes: SceneItem[], label: string) => {
    if (!targetScenes.length || batchRunning) return;
    batchCancelRef.current = false;
    setBatchRunning(true);
    notify(`${label} (${targetScenes.length} scene${targetScenes.length > 1 ? 's' : ''}, max ${MAX_CONCURRENT_JOBS} at a time)...`, 'info');

    let okCount = 0;
    let failCount = 0;
    let cursor = 0;

    const worker = async () => {
      while (!batchCancelRef.current) {
        const idx = cursor++;
        if (idx >= targetScenes.length) break;
        const ok = await generateSingleSceneArt(targetScenes[idx], true);
        if (ok) okCount += 1;
        else if (!batchCancelRef.current) failCount += 1;
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENT_JOBS, targetScenes.length) }, () => worker()),
    );

    setBatchRunning(false);
    if (batchCancelRef.current) {
      notify(`Batch stopped. ${okCount} completed image(s) were preserved.`, 'info');
    } else if (failCount > 0) {
      notify(`${okCount} generated, ${failCount} failed. Use "Retry Failed" without restarting completed scenes.`, 'error');
    } else {
      notify(`All ${okCount} scene image(s) generated and saved.`, 'success');
    }
  };

  const stopBatch = () => {
    batchCancelRef.current = true;
    Object.values(sceneAbortRefs.current).forEach((c) => c.abort());
  };

  const handleRegenerateSceneText = async (scene: SceneItem) => {
    setRefiningSceneId(scene.id);
    try {
      const res = await apiRequest<{ text: string }>('/api/ai/refine', {
        method: 'POST',
        body: {
          action: 'regenerate',
          sectionName: `Scene ${scene.sceneNumber}: ${scene.title}`,
          currentText: scene.narration || scene.description,
          contextSummary: activeProject.summary || activeProject.title,
          language: activeProject.language || 'English',
          tone: activeProject.tone || 'Balanced',
        },
      });
      updateScene(scene.id, { narration: res.text });
      notify('Scene narration regenerated.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to regenerate scene.', 'error');
    } finally {
      setRefiningSceneId(null);
    }
  };

  const addCharacter = () => {
    const next: CharacterItem = {
      name: `Character ${characters.length + 1}`,
      role: 'Supporting',
      visualDescription: 'Clothing, hair, palette notes for consistency',
    };
    updateActiveProject((prev) => ({ ...prev, characters: [...(prev.characters || []), next] }));
  };

  const rightPanel = (
    <div className="space-y-6">
      <div>
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Overview</h2>
        <div className="mt-2 space-y-1 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
          <div>Frames: <strong className="text-slate-900 dark:text-white">{scenes.length}</strong> / {VIDEO_MAX_SCENES}</div>
          <div>Included in Video: {includedScenes.length}</div>
          <div className={isOverDurationLimit ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''}>
            Est. Runtime: {formatDurationClock(totalDuration)} / {formatDurationClock(VIDEO_MAX_DURATION_SEC)}
          </div>
          <div>Illustrated: {scenes.length - missingImageScenes.length} / {scenes.length}</div>
        </div>
        {scenes.length < VIDEO_MAX_SCENES && (
          <button
            type="button"
            onClick={() => setShowAppendModal(true)}
            className="mt-3 w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-cyan-300 hover:bg-indigo-600 hover:text-white transition-colors"
          >
            <PlusCircle className="w-3.5 h-3.5" />
            Generate More Scenes
          </button>
        )}
        {isAiHorde && hordeQuota && !hordeQuota.usingByok && (
          <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400 font-mono-num">
            Free images left today: <strong className="text-slate-900 dark:text-white">{hordeQuota.remaining}</strong> / {hordeQuota.limit}
          </p>
        )}
        <Link
          to="/app/video"
          className="mt-4 w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
        >
          <Film className="w-3.5 h-3.5" />
          Open Video Studio
        </Link>
      </div>

      <div className="border-t border-slate-200 dark:border-[#242B3D] pt-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Character Notes</h2>
          <button
            type="button"
            onClick={addCharacter}
            className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
          >
            <UserPlus className="w-3.5 h-3.5" />
            Add
          </button>
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          Visual notes are added to scene prompts automatically (best-effort prompt consistency; exact likeness is not guaranteed across community models).
        </p>
        {characters.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            No character notes added yet.
          </p>
        ) : (
          <div className="space-y-2.5 max-h-80 overflow-y-auto">
            {characters.map((c, idx) => (
              <div
                key={idx}
                className="p-3 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] space-y-1.5"
              >
                <input
                  value={c.name}
                  onChange={(e) =>
                    updateActiveProject((prev) => ({
                      ...prev,
                      characters: (prev.characters || []).map((ch, i) =>
                        i === idx ? { ...ch, name: e.target.value } : ch,
                      ),
                    }))
                  }
                  className="w-full text-xs font-semibold bg-transparent border-b border-slate-200 dark:border-[#242B3D] pb-1 text-slate-900 dark:text-white"
                />
                <textarea
                  rows={2}
                  value={c.visualDescription}
                  onChange={(e) =>
                    updateActiveProject((prev) => ({
                      ...prev,
                      characters: (prev.characters || []).map((ch, i) =>
                        i === idx ? { ...ch, visualDescription: e.target.value } : ch,
                      ),
                    }))
                  }
                  className="w-full text-xs bg-transparent text-slate-600 dark:text-slate-300 resize-none"
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <StudioLayout title="Video — Scenes" domain="video" rightPanel={rightPanel}>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-2">
            <div>
              <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Scene Board</h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Arrange scenes, set durations, and generate or upload artwork for each frame.
              </p>
            </div>
            <VideoStepSwitcher group="scenes" />
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1C2232] cursor-pointer whitespace-nowrap">
              <Images className="w-3.5 h-3.5" />
              <span>Add Images</span>
              <input
                type="file"
                multiple
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  void handleAddImageFrames(e.target.files);
                  e.target.value = '';
                }}
                className="hidden"
              />
            </label>
            <button
              type="button"
              onClick={addScene}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Scene
            </button>
          </div>
        </div>

        {/* Scene Toolbar: Capacity Counter, View Switcher, Batch Generate, Selection & Shuffle */}
        {scenes.length > 0 && (
          <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-3.5 space-y-3">
            {isOverDurationLimit && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  Selected duration ({formatDurationClock(totalDuration)}) exceeds the 10:00 (600s) video limit. Trim frame durations or use "Fit to 10:00" in Video Studio.
                </span>
                <Link to="/app/video" className="font-semibold underline whitespace-nowrap">
                  Adjust in Video Studio
                </Link>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-2.5 text-slate-600 dark:text-slate-400 tabular-nums">
                <span>
                  Frames: <strong className="text-slate-900 dark:text-white">{scenes.length}/{VIDEO_MAX_SCENES}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  <strong className="text-slate-900 dark:text-white">{includedScenes.length}</strong> included
                </span>
                <span aria-hidden="true">·</span>
                <span className={isOverDurationLimit ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''}>
                  {formatDurationClock(totalDuration)} / {formatDurationClock(VIDEO_MAX_DURATION_SEC)}
                </span>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setAllIncluded(true)}
                  className="font-sans font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Include All
                </button>
                <button
                  type="button"
                  onClick={() => setAllIncluded(false)}
                  className="font-sans text-slate-500 hover:underline"
                >
                  Exclude All
                </button>
                <span aria-hidden="true">·</span>
                <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-[#242B3D] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    title="Detailed list view"
                    className={`px-2 py-1 inline-flex items-center gap-1 ${
                      viewMode === 'list'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]'
                    }`}
                  >
                    <List className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">List</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    title="Compact grid overview (ideal for up to 50 frames)"
                    className={`px-2 py-1 inline-flex items-center gap-1 ${
                      viewMode === 'grid'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]'
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Grid</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {scenes.length < VIDEO_MAX_SCENES && (
                  <button
                    type="button"
                    onClick={() => setShowAppendModal(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-cyan-300 hover:bg-indigo-600 hover:text-white font-semibold whitespace-nowrap transition-colors"
                  >
                    <PlusCircle className="w-3.5 h-3.5" />
                    + AI Scenes
                  </button>
                )}
                {!batchRunning ? (
                  <>
                    {missingImageScenes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void runBatchScenes(missingImageScenes, 'Generating missing scene art')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold whitespace-nowrap"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        Generate Missing ({missingImageScenes.length})
                      </button>
                    )}
                    {failedScenes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void runBatchScenes(failedScenes, 'Retrying failed scenes')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/40 text-rose-700 dark:text-rose-300 hover:bg-rose-500/10 font-medium whitespace-nowrap"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Retry Failed ({failedScenes.length})
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={stopBatch}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 font-semibold whitespace-nowrap"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    Stop Batch
                  </button>
                )}

                {preShuffleOrder && (
                  <button
                    type="button"
                    onClick={handleUndoShuffle}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 whitespace-nowrap"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    Undo Shuffle
                  </button>
                )}
                <button
                  type="button"
                  disabled={scenes.length < 2}
                  onClick={handleShuffleScenes}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1C2232] disabled:opacity-40 whitespace-nowrap"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  Shuffle
                </button>
              </div>
            </div>

            {/* Multi-select Bulk Actions Row */}
            <div className="pt-2 border-t border-slate-100 dark:border-[#242B3D] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => selectAllBulk(bulkSelectedCount < scenes.length)}
                  className="font-medium text-slate-700 dark:text-slate-300 hover:text-indigo-500"
                >
                  {bulkSelectedCount === scenes.length ? 'Clear Selection' : `Select All Frames (${scenes.length})`}
                </button>
                {bulkSelectedCount > 0 && (
                  <>
                    <span className="text-slate-400 tabular-nums">({bulkSelectedCount} selected):</span>
                    <button
                      type="button"
                      onClick={() => applyBulkInclude(true)}
                      className="px-2 py-1 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                    >
                      Include
                    </button>
                    <button
                      type="button"
                      onClick={() => applyBulkInclude(false)}
                      className="px-2 py-1 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                    >
                      Exclude
                    </button>
                    <div className="inline-flex items-center gap-1">
                      <input
                        type="number"
                        min={SCENE_MIN_DURATION_SEC}
                        max={SCENE_MAX_DURATION_SEC}
                        value={bulkDurationSec}
                        onChange={(e) => setBulkDurationSec(sanitizeDurationSec(e.target.value, 6))}
                        className="w-14 px-1.5 py-0.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={applyBulkDuration}
                        className="px-2 py-1 rounded border border-slate-200 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                      >
                        Set Sec
                      </button>
                    </div>
                    {!batchRunning && (
                      <button
                        type="button"
                        onClick={() => {
                          const target = scenes.filter((s) => bulkSelectedIds.has(s.id));
                          void runBatchScenes(target, 'Generating art for selected frames');
                        }}
                        className="px-2 py-1 rounded border border-indigo-500/40 text-indigo-600 dark:text-cyan-300 hover:bg-indigo-500/10 font-medium"
                      >
                        Generate Art
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void deleteBulkSelected()}
                      className="px-2 py-1 rounded border border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
                    >
                      Delete Selected
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-[#242B3D] flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-500 dark:text-slate-400">
                Image Engine:{' '}
                <strong className="text-slate-800 dark:text-slate-200">
                  {isAiHorde ? 'AI Horde (Free, no key required)' : `${parsedModel.provider} · ${parsedModel.modelId}`}
                </strong>
                {isAiHorde && hordeQuota && !hordeQuota.usingByok && (
                  <span className="ml-2 font-mono-num">
                    · {hordeQuota.remaining}/{hordeQuota.limit} left today
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={() => setShowProviderPicker((v) => !v)}
                className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-medium hover:underline"
              >
                <span>{showProviderPicker ? 'Hide Provider' : 'Change Provider'}</span>
                {showProviderPicker ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>

            {showProviderPicker && (
              <div className="pt-2 max-w-xl">
                <ModelSelectWithQuota
                  label="Scene Art Provider & Model"
                  task="image"
                  compact
                  models={models}
                  providers={providers}
                  vaultStatuses={vaultStatuses}
                  usageSnapshots={usageSnapshots}
                  value={selectedImageModelKey}
                  onChange={setSelectedImageModelKey}
                  onConnected={(status, quota) => {
                    updateVaultStatus(status);
                    updateQuotaSnapshot(quota);
                  }}
                />
              </div>
            )}
          </div>
        )}

        {scenes.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-10 text-center">
            <p className="text-sm text-slate-600 dark:text-slate-400">
              No scenes yet. Add your first scene card or upload image frames to begin.
            </p>
            <button
              type="button"
              onClick={addScene}
              className="mt-4 px-4 py-2 text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              Add First Scene
            </button>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4 max-h-[78vh] overflow-y-auto pr-1">
            {scenes.map((scene, idx) => {
              const imgUrl = scene.mediaAssetId ? mediaMap[scene.mediaAssetId] : undefined;
              const included = isSceneIncluded(scene);
              const job = sceneJobs[scene.id];
              const isBusy =
                job?.phase === 'submitting' ||
                job?.phase === 'queued' ||
                job?.phase === 'generating' ||
                job?.phase === 'fetching';
              const isSelected = bulkSelectedIds.has(scene.id);
              const hasAudio = Boolean(scene.audioAssetId);

              return (
                <div
                  key={scene.id}
                  draggable
                  onDragStart={(e) => {
                    setDragSceneId(scene.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', scene.id);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverSceneId !== scene.id) setDragOverSceneId(scene.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverSceneId === scene.id) setDragOverSceneId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const fromId = dragSceneId || e.dataTransfer.getData('text/plain');
                    reorderByDrop(fromId, scene.id);
                    setDragSceneId(null);
                    setDragOverSceneId(null);
                  }}
                  onDragEnd={() => {
                    setDragSceneId(null);
                    setDragOverSceneId(null);
                  }}
                  className={`rounded-xl border bg-white dark:bg-[#141925] p-3.5 space-y-2.5 transition-colors ${
                    dragOverSceneId === scene.id && dragSceneId !== scene.id
                      ? 'border-indigo-500 ring-2 ring-indigo-500/20'
                      : isSelected
                        ? 'border-cyan-500'
                        : 'border-slate-200 dark:border-[#242B3D]'
                  } ${included ? '' : 'opacity-65'}`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleBulkSelect(scene.id)}
                        title="Select frame for bulk actions"
                        className="accent-cyan-500"
                      />
                      <span className="font-mono-num font-semibold text-indigo-600 dark:text-indigo-400">
                        #{String(scene.sceneNumber).padStart(2, '0')}
                      </span>
                      <input
                        value={scene.title}
                        onChange={(e) => updateScene(scene.id, { title: e.target.value })}
                        className="min-w-0 flex-1 font-semibold bg-transparent border-b border-transparent focus:border-indigo-500 focus:outline-none text-slate-900 dark:text-white truncate"
                      />
                    </div>
                    <label className="inline-flex items-center gap-1 text-[11px] text-slate-500 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={included}
                        onChange={(e) => updateScene(scene.id, { includeInVideo: e.target.checked })}
                        className="accent-indigo-600"
                      />
                      <span>Video</span>
                    </label>
                  </div>

                  <div className="aspect-video rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-100 dark:bg-[#0B0F19] overflow-hidden flex items-center justify-center relative">
                    {imgUrl ? (
                      <img src={imgUrl} alt={scene.title} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                    ) : (
                      <ImageIcon className="w-6 h-6 text-slate-400 opacity-50" />
                    )}
                    {isBusy && (
                      <div className="absolute inset-0 bg-slate-950/70 flex flex-col items-center justify-center text-white text-xs gap-1">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>{job ? formatHordePhaseLabel(job.phase) : 'Working'}</span>
                      </div>
                    )}
                    {!included && !isBusy && (
                      <div className="absolute inset-x-0 bottom-0 bg-slate-950/80 text-amber-200 text-[10px] py-0.5 text-center">
                        Excluded
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>
                      {imgUrl ? (scene.imageAttribution ? 'Stock' : 'Art Ready') : 'No Image'} ·{' '}
                      {hasAudio ? 'Audio Ready' : 'No Audio'}
                    </span>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={SCENE_MIN_DURATION_SEC}
                        max={SCENE_MAX_DURATION_SEC}
                        step={0.5}
                        value={sanitizeDurationSec(scene.durationSec, 6)}
                        onChange={(e) => updateScene(scene.id, { durationSec: sanitizeDurationSec(e.target.value, 6) })}
                        className="w-14 px-1.5 py-0.5 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                      />
                      <span>s</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {isBusy ? (
                      <button
                        type="button"
                        onClick={() => sceneAbortRefs.current[scene.id]?.abort()}
                        className="flex-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-[#242B3D]"
                      >
                        Cancel
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void generateSingleSceneArt(scene)}
                        className="flex-1 px-2 py-1 text-[11px] font-semibold rounded bg-indigo-600 text-white hover:bg-indigo-700 whitespace-nowrap"
                      >
                        {imgUrl ? 'Regenerate' : 'Gen Art'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => duplicateScene(scene.id)}
                      title="Duplicate frame"
                      className="p-1.5 rounded border border-slate-200 dark:border-[#242B3D] text-slate-500 hover:text-indigo-500"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveScene(idx, -1)}
                      disabled={idx === 0}
                      className="p-1.5 rounded border border-slate-200 dark:border-[#242B3D] disabled:opacity-30"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveScene(idx, 1)}
                      disabled={idx === scenes.length - 1}
                      className="p-1.5 rounded border border-slate-200 dark:border-[#242B3D] disabled:opacity-30"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeScene(scene.id)}
                      className="p-1.5 rounded border border-slate-200 dark:border-[#242B3D] text-slate-500 hover:text-rose-500"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-4 max-h-[78vh] overflow-y-auto pr-1">
            {scenes.map((scene, idx) => {
              const imgUrl = scene.mediaAssetId ? mediaMap[scene.mediaAssetId] : undefined;
              const included = isSceneIncluded(scene);
              const isDropTarget = dragOverSceneId === scene.id && dragSceneId !== scene.id;
              const job = sceneJobs[scene.id];
              const isBusy =
                job?.phase === 'submitting' ||
                job?.phase === 'queued' ||
                job?.phase === 'generating' ||
                job?.phase === 'fetching';
              const isSelected = bulkSelectedIds.has(scene.id);
              const hasAudio = Boolean(scene.audioAssetId);

              return (
                <div
                  key={scene.id}
                  draggable
                  onDragStart={(e) => {
                    setDragSceneId(scene.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', scene.id);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverSceneId !== scene.id) setDragOverSceneId(scene.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverSceneId === scene.id) setDragOverSceneId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const fromId = dragSceneId || e.dataTransfer.getData('text/plain');
                    reorderByDrop(fromId, scene.id);
                    setDragSceneId(null);
                    setDragOverSceneId(null);
                  }}
                  onDragEnd={() => {
                    setDragSceneId(null);
                    setDragOverSceneId(null);
                  }}
                  className={`rounded-xl border bg-white dark:bg-[#141925] p-4 sm:p-5 grid lg:grid-cols-12 gap-5 transition-colors ${
                    isDropTarget
                      ? 'border-indigo-500 ring-2 ring-indigo-500/20'
                      : isSelected
                        ? 'border-cyan-500'
                        : 'border-slate-200 dark:border-[#242B3D]'
                  } ${included ? '' : 'opacity-60'}`}
                >
                  {/* Visual Frame */}
                  <div className="lg:col-span-4 space-y-2.5">
                    <div className="aspect-video rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-100 dark:bg-[#0B0F19] overflow-hidden flex items-center justify-center relative">
                      {imgUrl ? (
                        <img
                          src={imgUrl}
                          alt={scene.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="text-center px-4 text-xs text-slate-500 dark:text-slate-400">
                          <ImageIcon className="w-6 h-6 mx-auto mb-1 opacity-50" />
                          No artwork yet
                        </div>
                      )}
                      {isBusy && (
                        <div className="absolute inset-0 bg-slate-950/65 flex flex-col items-center justify-center px-3 text-center text-white text-xs gap-1.5">
                          <Loader2 className="w-5 h-5 animate-spin" />
                          <span className="font-semibold">{job ? formatHordePhaseLabel(job.phase) : 'Working'}</span>
                          <span className="opacity-90">{job?.message || 'Generating...'}</span>
                          {typeof job?.waitTimeSec === 'number' && job.waitTimeSec > 0 && (
                            <span className="font-mono-num text-[11px] opacity-80">
                              Est. ~{job.waitTimeSec}s
                            </span>
                          )}
                        </div>
                      )}
                      {!included && !isBusy && (
                        <div className="absolute inset-x-0 bottom-0 bg-slate-950/80 text-amber-200 text-[11px] font-medium px-2 py-1 text-center">
                          Excluded from video
                        </div>
                      )}
                    </div>

                    {job && !isBusy && job.suggestedConfig && (job.phase === 'failed' || job.phase === 'unavailable') && (
                      <AiHordeRecoveryCard
                        compact
                        message={job.message || 'Generation could not complete.'}
                        code={job.code}
                        requiredKudos={job.requiredKudos}
                        suggestedConfig={job.suggestedConfig || AI_HORDE_FREE_RETRY_PRESET}
                        onRetryPreset={(cfg) => void generateSingleSceneArt(scene, false, cfg)}
                      />
                    )}

                    {job && !isBusy && !job.suggestedConfig && (job.phase === 'failed' || job.phase === 'cancelled' || job.phase === 'unavailable') && (
                      <p className={`text-[11px] leading-snug ${job.phase === 'unavailable' ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'}`}>
                        {formatHordePhaseLabel(job.phase)}: {job.message}
                      </p>
                    )}

                    <div className="flex flex-wrap gap-1.5">
                      {isBusy ? (
                        <button
                          type="button"
                          onClick={() => sceneAbortRefs.current[scene.id]?.abort()}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                        >
                          <Square className="w-3 h-3 fill-current" />
                          Cancel
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void generateSingleSceneArt(scene)}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white whitespace-nowrap"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          {job?.phase === 'failed' ? 'Retry Art' : imgUrl ? 'Regenerate' : 'Generate Art'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setStockQueryVariant(0);
                          setStockPickerSceneId(scene.id);
                        }}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232] whitespace-nowrap"
                      >
                        <Search className="w-3.5 h-3.5 text-indigo-500" />
                        Find Stock
                      </button>
                      <label className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232] cursor-pointer whitespace-nowrap">
                        <Upload className="w-3.5 h-3.5" />
                        {imgUrl ? 'Replace' : 'Upload'}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadSceneImage(scene.id, f);
                            e.target.value = '';
                          }}
                          className="hidden"
                        />
                      </label>
                      {imgUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            updateScene(scene.id, {
                              mediaAssetId: undefined,
                              imageAttribution: undefined,
                            })
                          }
                          title="Remove image"
                          aria-label="Remove scene image"
                          className="inline-flex items-center justify-center px-2 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-500 hover:text-rose-500"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {scene.imageAttribution && imgUrl && (
                      <StockImageAttributionBadge
                        attribution={scene.imageAttribution}
                        compact
                        onRefreshSearch={() => {
                          setStockQueryVariant(0);
                          setStockPickerSceneId(scene.id);
                        }}
                      />
                    )}
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-2 tabular-nums">
                      <span>{imgUrl ? 'Image Ready' : 'Missing Image'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        {hasAudio && <Volume2 className="w-3 h-3 text-cyan-500" />}
                        {hasAudio ? 'Narration Attached' : 'No Narration Audio'}
                      </span>
                    </div>
                  </div>

                  {/* Scene Details */}
                  <div className="lg:col-span-8 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 flex-1 min-w-0">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleBulkSelect(scene.id)}
                          title="Select frame for bulk actions"
                          className="accent-cyan-500 shrink-0"
                        />
                        <span
                          title="Drag to reorder scene"
                          className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-grab active:cursor-grabbing shrink-0"
                        >
                          <GripVertical className="w-4 h-4" />
                        </span>
                        <label
                          className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 shrink-0 cursor-pointer"
                          title="Include this scene in final video"
                        >
                          <input
                            type="checkbox"
                            checked={included}
                            onChange={(e) => updateScene(scene.id, { includeInVideo: e.target.checked })}
                            className="accent-indigo-600"
                          />
                          <span className="hidden sm:inline">Include</span>
                        </label>
                        <span className="font-mono-num text-xs font-semibold text-indigo-600 dark:text-indigo-400 shrink-0">
                          {String(scene.sceneNumber).padStart(2, '0')}
                        </span>
                        <input
                          value={scene.title}
                          onChange={(e) => updateScene(scene.id, { title: e.target.value })}
                          className="flex-1 min-w-0 font-semibold text-base bg-transparent border-b border-transparent focus:border-indigo-500 focus:outline-none text-slate-900 dark:text-white"
                        />
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => duplicateScene(scene.id)}
                          title="Duplicate frame"
                          aria-label="Duplicate scene"
                          className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-[#1C2232] text-slate-500 hover:text-indigo-500"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveScene(idx, -1)}
                          disabled={idx === 0}
                          aria-label="Move scene up"
                          className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-30"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveScene(idx, 1)}
                          disabled={idx === scenes.length - 1}
                          aria-label="Move scene down"
                          className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-[#1C2232] disabled:opacity-30"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={refiningSceneId === scene.id}
                          onClick={() => void handleRegenerateSceneText(scene)}
                          title="Regenerate narration"
                          aria-label="Regenerate scene narration"
                          className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                        >
                          {refiningSceneId === scene.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RefreshCw className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeScene(scene.id)}
                          aria-label="Delete scene"
                          className="p-1.5 rounded text-slate-500 hover:text-rose-500"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="grid sm:grid-cols-3 gap-2.5">
                      <input
                        value={scene.location}
                        onChange={(e) => updateScene(scene.id, { location: e.target.value })}
                        placeholder="Location"
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                      <input
                        value={scene.cameraAngle}
                        onChange={(e) => updateScene(scene.id, { cameraAngle: e.target.value })}
                        placeholder="Camera angle"
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                      <div className="flex items-center gap-2">
                        <label className="text-xs text-slate-500 shrink-0">Duration (s)</label>
                        <input
                          type="number"
                          min={SCENE_MIN_DURATION_SEC}
                          max={SCENE_MAX_DURATION_SEC}
                          step={0.5}
                          value={sanitizeDurationSec(scene.durationSec, 6)}
                          onChange={(e) => updateScene(scene.id, { durationSec: sanitizeDurationSec(e.target.value, 6) })}
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] font-mono-num"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Visual Description
                      </label>
                      <textarea
                        rows={2}
                        value={scene.description}
                        onChange={(e) => updateScene(scene.id, { description: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>

                    <div className="grid sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 mb-1">
                          Narration
                        </label>
                        <textarea
                          rows={2}
                          value={scene.narration}
                          onChange={(e) => updateScene(scene.id, { narration: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-500 mb-1">
                          Dialogue
                        </label>
                        <textarea
                          rows={2}
                          value={scene.dialogue}
                          onChange={(e) => updateScene(scene.id, { dialogue: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Image Prompt
                      </label>
                      <input
                        value={scene.imagePrompt}
                        onChange={(e) => updateScene(scene.id, { imagePrompt: e.target.value })}
                        placeholder="Describe what should appear in this frame..."
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {cropQueue[0] && (
        <ImageCropAdjustModal
          file={cropQueue[0].file}
          title={cropQueue[0].targetSceneId ? 'Crop & Adjust Scene Image' : 'Crop & Adjust New Frame'}
          queueLabel={
            cropQueueTotal > 1
              ? `Image ${cropQueueTotal - cropQueue.length + 1} of ${cropQueueTotal}`
              : undefined
          }
          defaultAspect="16:9"
          onCancel={() => {
            setCropQueue([]);
            setCropQueueTotal(0);
          }}
          onSkip={cropQueue.length > 1 ? advanceCropQueue : undefined}
          onApply={handleApplyCroppedImage}
        />
      )}

      {stockPickerSceneId && (() => {
        const targetScene = scenes.find((s) => s.id === stockPickerSceneId);
        if (!targetScene) return null;
        const suggestedQuery = extractVisualSearchQuery(targetScene, stockQueryVariant);
        const handleSelectForScene = async (payload: SelectedStockImagePayload) => {
          const assetId = `stock_${targetScene.id}_${Date.now()}`;
          await saveMediaAsset({
            id: assetId,
            projectId: activeProject.id,
            kind: 'image',
            mimeType: payload.mimeType || 'image/jpeg',
            name: `${payload.item.provider}-${payload.item.externalId}.jpg`,
            dataUrl: payload.imageUrl,
            createdAt: new Date().toISOString(),
          });
          setMediaMap((prev) => ({ ...prev, [assetId]: payload.imageUrl }));
          updateScene(targetScene.id, {
            mediaAssetId: assetId,
            imageAttribution: payload.attribution,
          });
          setStockPickerSceneId(null);
          notify(`Applied ${payload.item.sourceName} image to Scene ${targetScene.sceneNumber}.`, 'success');
        };
        return (
          <div
            className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Search stock image for scene"
            onClick={() => setStockPickerSceneId(null)}
          >
            <div
              className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-[#242B3D]">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                    Find Stock Image · Scene {targetScene.sceneNumber}: {targetScene.title}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Nothing is auto-inserted. Review options and click Use for Scene to confirm.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setStockPickerSceneId(null)}
                  aria-label="Close stock image picker"
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-5 overflow-y-auto">
                <StockImageSearchPanel
                  compact
                  autoSearchOnMount
                  initialQuery={suggestedQuery}
                  defaultOrientation="landscape"
                  defaultAspect="16:9"
                  selectLabel="Use for Scene"
                  onRegenerateQuery={() => {
                    const nextVariant = stockQueryVariant + 1;
                    setStockQueryVariant(nextVariant);
                    return extractVisualSearchQuery(targetScene, nextVariant);
                  }}
                  onSelect={handleSelectForScene}
                />
              </div>
            </div>
          </div>
        );
      })()}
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
            notify(`Appended ${newScenes.length} continuation frame(s).`, 'success');
          }}
          onError={(msg) => notify(msg, 'error')}
        />
      )}
    </StudioLayout>
  );
}
