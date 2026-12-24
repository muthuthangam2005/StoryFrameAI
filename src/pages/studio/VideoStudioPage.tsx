import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  Film,
  GripVertical,
  Headphones,
  Image as ImageIcon,
  Images,
  Loader2,
  Music,
  Pause,
  Pencil,
  Play,
  Plus,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { StudioLayout } from '../../components/StudioLayout';
import {
  ImageCropAdjustModal,
  validateImageUploadFile,
  type AspectPreset,
  type CroppedImageResult,
} from '../../components/ImageCropAdjustModal';
import { useProjects } from '../../context/ProjectContext';
import { useToast } from '../../context/ToastContext';
import { downloadBlob, sanitizeFilename } from '../../lib/exporters';
import {
  importLibraryAudioToProject,
  listFreeAudioLibrary,
  listMediaForProject,
  saveMediaAsset,
  type StoredMediaAsset,
} from '../../lib/mediaDb';
import {
  computeFitToMaxDurationPlan,
  computeSceneTimeline,
  drawCompleteSceneFrame,
  formatDurationClock,
  getIncludedScenes,
  getServerRenderCapabilities,
  getVideoDimensions,
  isSceneIncluded,
  measureBlobAudioDuration,
  renderProjectMp4,
  renumberScenes,
  sanitizeDurationSec,
  shuffleScenes,
  terminateActiveFfmpeg,
  type RenderProgress,
  type ServerRenderCapabilities,
} from '../../lib/videoPipeline';
import {
  SCENE_MAX_DURATION_SEC,
  SCENE_MIN_DURATION_SEC,
  VIDEO_MAX_DURATION_SEC,
  VIDEO_MAX_SCENES,
} from '../../../shared/studioLimits';
import type { SceneItem, VideoSettings } from '../../types/storyframe';

const MAX_VIDEO_SECONDS = VIDEO_MAX_DURATION_SEC;
const LIB_PREFIX = 'lib::';

interface PendingCropItem {
  file: File;
  targetSceneId?: string;
}

export function VideoStudioPage() {
  const { activeProject, updateActiveProject, createEmptyProject } = useProjects();
  const { confirm, notify } = useToast();

  const [mediaAssets, setMediaAssets] = useState<StoredMediaAsset[]>([]);
  const [libraryAudioAssets, setLibraryAudioAssets] = useState<StoredMediaAsset[]>([]);
  const [rendering, setRendering] = useState(false);
  const [progress, setProgress] = useState<RenderProgress>({
    stage: 'preparing',
    message: 'Ready',
    percent: 0,
  });
  const [renderError, setRenderError] = useState('');
  const [previewIdx, setPreviewIdx] = useState(0); // index within includedScenes
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [exportedVideoUrl, setExportedVideoUrl] = useState<string | null>(null);
  const [exportedBlob, setExportedBlob] = useState<Blob | null>(null);
  const [exportedSummary, setExportedSummary] = useState('');
  const [savingToLibrary, setSavingToLibrary] = useState(false);

  // Scene management & rendering capabilities UI state
  const [expandedEditId, setExpandedEditId] = useState<string | null>(null);
  const [dragSceneId, setDragSceneId] = useState<string | null>(null);
  const [dragOverSceneId, setDragOverSceneId] = useState<string | null>(null);
  const [preShuffleOrder, setPreShuffleOrder] = useState<string[] | null>(null);
  const [cropQueue, setCropQueue] = useState<PendingCropItem[]>([]);
  const [cropQueueTotal, setCropQueueTotal] = useState(0);
  const [sceneFilter, setSceneFilter] = useState<'all' | 'included' | 'excluded'>('all');
  const [showAdvancedRender, setShowAdvancedRender] = useState(false);
  const [fullStoryDurationSec, setFullStoryDurationSec] = useState(0);
  const [serverCapabilities, setServerCapabilities] = useState<ServerRenderCapabilities>({
    serverFfmpegAvailable: false,
    maxScenes: VIDEO_MAX_SCENES,
    maxDurationSec: VIDEO_MAX_DURATION_SEC,
  });

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cancelRenderRef = useRef(false);
  const previewTimerRef = useRef<number | null>(null);
  const previewSceneAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewFullAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewMusicRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    void getServerRenderCapabilities().then(setServerCapabilities);
  }, []);

  const loadAssets = async (pid: string) => {
    const [projAssets, libAssets] = await Promise.all([
      listMediaForProject(pid),
      listFreeAudioLibrary(),
    ]);
    setMediaAssets(projAssets);
    setLibraryAudioAssets(libAssets);
  };

  useEffect(() => {
    if (!activeProject) return;
    void loadAssets(activeProject.id);
  }, [activeProject?.id]);

  useEffect(() => {
    return () => {
      if (exportedVideoUrl) URL.revokeObjectURL(exportedVideoUrl);
    };
  }, [exportedVideoUrl]);

  // Stop live preview on unmount
  useEffect(() => {
    return () => {
      if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
      previewSceneAudioRef.current?.pause();
      previewFullAudioRef.current?.pause();
      previewMusicRef.current?.pause();
    };
  }, []);

  const settings: VideoSettings = activeProject?.videoSettings || {
    aspectRatio: '16:9',
    transition: 'fade',
    showCaptions: true,
    showTextOverlay: true,
    bgMusicVolume: 0.25,
    audioMixMode: 'both',
    autoFitDurations: true,
  };

  const scenes: SceneItem[] = activeProject?.scenes || [];
  const includedScenes = useMemo(() => getIncludedScenes(scenes), [scenes]);
  const audioAssets = useMemo(() => mediaAssets.filter((a) => a.kind === 'audio'), [mediaAssets]);
  const musicAssets = useMemo(() => mediaAssets.filter((a) => a.kind === 'music'), [mediaAssets]);
  const imageMap = useMemo(
    () => new Map(mediaAssets.filter((a) => a.kind === 'image').map((a) => [a.id, a.dataUrl])),
    [mediaAssets],
  );

  useEffect(() => {
    const id = settings.fullStoryAudioAssetId;
    if (!id) {
      setFullStoryDurationSec(0);
      return;
    }
    const found = audioAssets.find((a) => a.id === id);
    if (!found) {
      setFullStoryDurationSec(0);
      return;
    }
    let cancelled = false;
    void fetch(found.dataUrl)
      .then((r) => r.blob())
      .then((b) => measureBlobAudioDuration(b))
      .then((sec) => {
        if (!cancelled) setFullStoryDurationSec(sec || 0);
      })
      .catch(() => {
        if (!cancelled) setFullStoryDurationSec(0);
      });
    return () => {
      cancelled = true;
    };
  }, [settings.fullStoryAudioAssetId, audioAssets]);

  // Timeline strictly computed on included scenes so preview & render match exactly
  const timelineMeta = useMemo(() => {
    const durMap = new Map<string, number>();
    for (const sc of includedScenes) {
      if (sc.audioDurationSec && sc.audioDurationSec > 0) durMap.set(sc.id, sc.audioDurationSec);
    }
    return computeSceneTimeline(includedScenes, durMap, fullStoryDurationSec, settings);
  }, [includedScenes, fullStoryDurationSec, settings]);

  const entryBySceneId = useMemo(
    () => new Map(timelineMeta.entries.map((e) => [e.scene.id, e])),
    [timelineMeta.entries],
  );

  const safePreviewIdx = includedScenes.length
    ? Math.max(0, Math.min(includedScenes.length - 1, previewIdx))
    : 0;

  useEffect(() => {
    if (previewIdx !== safePreviewIdx) {
      setPreviewIdx(safePreviewIdx);
    }
  }, [previewIdx, safePreviewIdx]);

  const totalSec = Math.round(timelineMeta.totalDurationSec);
  const isOverDurationLimit = totalSec > MAX_VIDEO_SECONDS;
  const scenesWithAudioCount = includedScenes.filter((s) => Boolean(s.audioAssetId)).length;
  const hasFullStoryAudio = Boolean(
    settings.fullStoryAudioAssetId && audioAssets.some((a) => a.id === settings.fullStoryAudioAssetId),
  );
  const filteredScenes = useMemo(() => {
    if (sceneFilter === 'included') return scenes.filter(isSceneIncluded);
    if (sceneFilter === 'excluded') return scenes.filter((s) => !isSceneIncluded(s));
    return scenes;
  }, [scenes, sceneFilter]);

  // Draw preview frame whenever selected included scene or visual settings change
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    const { w, h } = getVideoDimensions(
      settings.aspectRatio,
      settings.resolutionPreset === '1080p' ? '1080p' : '720p',
    );
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const scene = includedScenes[safePreviewIdx];
    if (!scene) {
      ctx.fillStyle = '#0f1629';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 26px sans-serif';
      ctx.textBaseline = 'middle';
      const msg = scenes.length
        ? 'Select at least one scene to preview the final video'
        : 'Add scenes or image frames to compose your video';
      ctx.fillText(msg, 48, h / 2);
      return;
    }

    const imgUrl = scene.mediaAssetId ? imageMap.get(scene.mediaAssetId) : undefined;
    if (imgUrl) {
      const img = new Image();
      img.onload = () => drawCompleteSceneFrame(ctx, scene, img, w, h, safePreviewIdx, settings);
      img.onerror = () => drawCompleteSceneFrame(ctx, scene, undefined, w, h, safePreviewIdx, settings);
      img.src = imgUrl;
    } else {
      drawCompleteSceneFrame(ctx, scene, undefined, w, h, safePreviewIdx, settings);
    }
  }, [safePreviewIdx, includedScenes, scenes.length, settings, imageMap]);

  const stopLivePreview = () => {
    setIsPlayingPreview(false);
    if (previewTimerRef.current) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    previewSceneAudioRef.current?.pause();
    previewFullAudioRef.current?.pause();
    previewMusicRef.current?.pause();
  };

  const playScenePreviewStep = (idx: number) => {
    if (idx >= timelineMeta.entries.length) {
      stopLivePreview();
      setPreviewIdx(0);
      return;
    }
    setPreviewIdx(idx);
    const entry = timelineMeta.entries[idx];
    const mixMode = settings.audioMixMode || 'both';
    const includePerScene = mixMode === 'per_scene' || mixMode === 'both';

    if (previewSceneAudioRef.current) {
      previewSceneAudioRef.current.pause();
      previewSceneAudioRef.current = null;
    }
    if (includePerScene && entry.scene.audioAssetId) {
      const asset = audioAssets.find((a) => a.id === entry.scene.audioAssetId);
      if (asset) {
        const audio = new Audio(asset.dataUrl);
        previewSceneAudioRef.current = audio;
        audio.play().catch(() => {});
      }
    }

    previewTimerRef.current = window.setTimeout(() => {
      playScenePreviewStep(idx + 1);
    }, Math.max(1000, Math.round(entry.durationSec * 1000)));
  };

  const startLivePreview = (startAt = 0) => {
    if (!includedScenes.length) return;
    stopLivePreview();
    setIsPlayingPreview(true);

    const mixMode = settings.audioMixMode || 'both';
    const includeFullStory = mixMode === 'full_story' || mixMode === 'both';
    if (includeFullStory && settings.fullStoryAudioAssetId && startAt === 0) {
      const asset = audioAssets.find((a) => a.id === settings.fullStoryAudioAssetId);
      if (asset) {
        const fullAudio = new Audio(asset.dataUrl);
        fullAudio.volume = mixMode === 'both' && scenesWithAudioCount > 0 ? 0.65 : 1.0;
        previewFullAudioRef.current = fullAudio;
        fullAudio.play().catch(() => {});
      }
    }

    if (settings.bgMusicAssetId) {
      const music = musicAssets.find((m) => m.id === settings.bgMusicAssetId);
      if (music) {
        const mAudio = new Audio(music.dataUrl);
        mAudio.loop = true;
        mAudio.volume = Math.max(0, Math.min(1, settings.bgMusicVolume ?? 0.25));
        previewMusicRef.current = mAudio;
        mAudio.play().catch(() => {});
      }
    }

    playScenePreviewStep(startAt);
  };

  if (!activeProject) {
    return (
      <StudioLayout title="Video Studio">
        <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-8 text-center max-w-lg mx-auto">
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">No Video Project Active</h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            Create a project or open a storyboard to arrange frames, preview the sequence, and render frame-exact MP4 videos with merged narration.
          </p>
          <button
            type="button"
            onClick={() => void createEmptyProject('video', 'New Video Project')}
            className="mt-5 px-4 py-2 text-sm font-semibold rounded-lg bg-indigo-600 text-white"
          >
            Create Video Project
          </button>
        </div>
      </StudioLayout>
    );
  }

  const updateSettings = (patch: Partial<VideoSettings>) => {
    updateActiveProject((prev) => ({
      ...prev,
      videoSettings: { ...settings, ...patch },
    }));
  };

  const updateScene = (sceneId: string, patch: Partial<SceneItem>) => {
    updateActiveProject((prev) => ({
      ...prev,
      scenes: (prev.scenes || []).map((s) => (s.id === sceneId ? { ...s, ...patch } : s)),
    }));
  };

  const addBlankScene = () => {
    if (scenes.length >= VIDEO_MAX_SCENES) {
      notify(`Maximum ${VIDEO_MAX_SCENES} frames reached. Delete or exclude a frame first.`, 'error');
      return;
    }
    const nextNum = scenes.length + 1;
    const created: SceneItem = {
      id: `sc_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      sceneNumber: nextNum,
      title: `Scene ${nextNum}`,
      description: '',
      characters: [],
      location: '',
      cameraAngle: '',
      visualComposition: '',
      dialogue: '',
      narration: '',
      imagePrompt: '',
      durationSec: 5,
      includeInVideo: true,
    };
    updateActiveProject((prev) => ({ ...prev, scenes: renumberScenes([...(prev.scenes || []), created]) }), true);
    setExpandedEditId(created.id);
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
    notify(`Duplicated "${source.title}".`, 'success');
  };

  const handleFitToMaxDuration = () => {
    const durMap = new Map<string, number>();
    for (const sc of includedScenes) {
      if (sc.audioDurationSec && sc.audioDurationSec > 0) durMap.set(sc.id, sc.audioDurationSec);
    }
    const plan = computeFitToMaxDurationPlan(
      scenes,
      durMap,
      fullStoryDurationSec,
      settings,
      MAX_VIDEO_SECONDS,
    );
    if (!plan.achievable) {
      notify(
        plan.reason || `Cannot automatically compress below ${formatDurationClock(MAX_VIDEO_SECONDS)}.`,
        'error',
      );
      return;
    }
    updateActiveProject((prev) => ({ ...prev, scenes: plan.fittedScenes }), true);
    setRenderError('');
    notify(`Adjusted frame durations cleanly to ${formatDurationClock(plan.newTotalSec)} (within 10:00 limit).`, 'success');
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
        notify(`Only ${remainingSlots} frame slot(s) left (max ${VIDEO_MAX_SCENES}). Extra files were skipped.`, 'info');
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
    setPreviewIdx(0);
    notify('Shuffled frame order. Click "Undo Shuffle" to restore.', 'info');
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
    notify('Restored previous frame order.', 'success');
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

  const handleDeleteScene = async (sc: SceneItem) => {
    const ok = await confirm({
      title: `Remove "${sc.title}"?`,
      message: 'This frame will be deleted from the project timeline.',
      confirmLabel: 'Delete Frame',
      destructive: true,
    });
    if (!ok) return;
    stopLivePreview();
    if (expandedEditId === sc.id) setExpandedEditId(null);
    updateActiveProject(
      (prev) => ({ ...prev, scenes: renumberScenes((prev.scenes || []).filter((s) => s.id !== sc.id)) }),
      true,
    );
    notify(`Deleted "${sc.title}".`, 'info');
  };

  const handleUploadAudioFile = async (
    file: File,
    target: { kind: 'music' } | { kind: 'full_story' } | { kind: 'scene'; sceneId: string },
  ) => {
    if (file.size > 20 * 1024 * 1024) {
      notify('Audio file exceeds the 20 MB limit.', 'error');
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read audio file'));
      reader.readAsDataURL(file);
    });
    const measuredSec = await measureBlobAudioDuration(file);
    const assetId = `${target.kind === 'music' ? 'music' : 'audio'}_${activeProject.id}_${Date.now()}`;
    await saveMediaAsset({
      id: assetId,
      projectId: activeProject.id,
      kind: target.kind === 'music' ? 'music' : 'audio',
      mimeType: file.type || 'audio/mpeg',
      name: file.name,
      dataUrl,
      createdAt: new Date().toISOString(),
    });
    await loadAssets(activeProject.id);

    if (target.kind === 'music') {
      updateSettings({ bgMusicAssetId: assetId, bgMusicName: file.name });
      notify(`Background music "${file.name}" attached.`, 'success');
    } else if (target.kind === 'full_story') {
      updateSettings({ fullStoryAudioAssetId: assetId, fullStoryAudioName: file.name });
      notify(`Full-story narration "${file.name}" attached.`, 'success');
    } else {
      updateActiveProject((prev) => ({
        ...prev,
        scenes: (prev.scenes || []).map((s) =>
          s.id === target.sceneId
            ? {
                ...s,
                audioAssetId: assetId,
                audioDurationSec: measuredSec || s.audioDurationSec,
                durationSec:
                  measuredSec > 0 ? Math.max(sanitizeDurationSec(s.durationSec, 6), Math.ceil(measuredSec)) : s.durationSec,
              }
            : s,
        ),
      }));
      notify(`Narration "${file.name}" attached to scene.`, 'success');
    }
  };

  const handleSelectAudioOption = async (
    rawValue: string,
    target: { kind: 'full_story' } | { kind: 'scene'; sceneId: string },
  ) => {
    if (!rawValue) {
      if (target.kind === 'full_story') {
        updateSettings({ fullStoryAudioAssetId: undefined, fullStoryAudioName: undefined });
      } else {
        updateScene(target.sceneId, { audioAssetId: undefined, audioDurationSec: undefined });
      }
      return;
    }

    if (rawValue.startsWith(LIB_PREFIX)) {
      const libId = rawValue.slice(LIB_PREFIX.length);
      const copied = await importLibraryAudioToProject(libId, activeProject.id);
      if (!copied) {
        notify('Could not import clip from Free Audio Library.', 'error');
        return;
      }
      let measuredSec = 0;
      try {
        const resp = await fetch(copied.dataUrl);
        const blob = await resp.blob();
        measuredSec = await measureBlobAudioDuration(blob);
      } catch {
        measuredSec = 0;
      }
      await loadAssets(activeProject.id);

      if (target.kind === 'full_story') {
        updateSettings({ fullStoryAudioAssetId: copied.id, fullStoryAudioName: copied.name });
        notify(`Imported "${copied.name}" from Free Audio Library as Full-Story Track.`, 'success');
      } else {
        updateActiveProject((prev) => ({
          ...prev,
          scenes: (prev.scenes || []).map((s) =>
            s.id === target.sceneId
              ? {
                  ...s,
                  audioAssetId: copied.id,
                  audioDurationSec: measuredSec || s.audioDurationSec,
                  durationSec:
                    measuredSec > 0 ? Math.max(sanitizeDurationSec(s.durationSec, 6), Math.ceil(measuredSec)) : s.durationSec,
                }
              : s,
          ),
        }));
        notify(`Imported "${copied.name}" from Free Audio Library onto scene.`, 'success');
      }
      return;
    }

    if (target.kind === 'full_story') {
      const found = audioAssets.find((a) => a.id === rawValue);
      updateSettings({ fullStoryAudioAssetId: rawValue, fullStoryAudioName: found?.name });
    } else {
      const found = audioAssets.find((a) => a.id === rawValue);
      let measuredSec = 0;
      if (found) {
        try {
          const resp = await fetch(found.dataUrl);
          measuredSec = await measureBlobAudioDuration(await resp.blob());
        } catch {
          measuredSec = 0;
        }
      }
      updateScene(target.sceneId, {
        audioAssetId: rawValue,
        audioDurationSec: measuredSec || undefined,
      });
    }
  };

  const handleUploadSceneFrame = (sceneId: string, file: File) => {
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
      await saveMediaAsset({
        id: assetId,
        projectId: activeProject.id,
        kind: 'image',
        mimeType: result.mimeType,
        name: result.name,
        dataUrl: result.dataUrl,
        createdAt: new Date().toISOString(),
      });
      await loadAssets(activeProject.id);
      updateScene(sceneId, { mediaAssetId: assetId });
      notify(`Frame image applied (${result.width}×${result.height}px).`, 'success');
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
      await loadAssets(activeProject.id);
      const stem = result.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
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

  const handleRenderMp4 = async () => {
    if (!includedScenes.length) {
      setRenderError('Select at least one scene to include before rendering a video.');
      return;
    }
    if (includedScenes.length > VIDEO_MAX_SCENES) {
      setRenderError(`A single video export supports up to ${VIDEO_MAX_SCENES} scenes.`);
      return;
    }
    if (totalSec > MAX_VIDEO_SECONDS) {
      setRenderError(
        `Estimated duration (${formatDurationClock(totalSec)}) exceeds the 10:00 (${MAX_VIDEO_SECONDS}s) maximum. Shorten individual scenes or click "Fit to 10:00".`,
      );
      return;
    }
    stopLivePreview();
    setRenderError('');
    if (exportedVideoUrl) {
      URL.revokeObjectURL(exportedVideoUrl);
    }
    setExportedVideoUrl(null);
    setExportedBlob(null);
    setExportedSummary('');
    setRendering(true);
    setProgress({ stage: 'preparing', message: 'Preparing scene timeline...', percent: 2 });
    cancelRenderRef.current = false;

    try {
      const result = await renderProjectMp4({
        scenes: includedScenes,
        settings,
        imageMap,
        audioAssets: audioAssets.map((a) => ({ id: a.id, dataUrl: a.dataUrl, name: a.name })),
        musicAssets: musicAssets.map((m) => ({ id: m.id, dataUrl: m.dataUrl, name: m.name })),
        isCancelled: () => cancelRenderRef.current,
        onProgress: setProgress,
      });

      if (cancelRenderRef.current) {
        notify('MP4 rendering cancelled.', 'info');
        return;
      }

      const outUrl = URL.createObjectURL(result.blob);
      setExportedBlob(result.blob);
      setExportedVideoUrl(outUrl);
      const engineLabel = result.engine === 'server' ? 'Server FFmpeg' : 'Browser FFmpeg.wasm';
      setExportedSummary(
        `${result.sceneCount} scene${result.sceneCount === 1 ? '' : 's'} · ${formatDurationClock(result.totalDurationSec)} (${result.totalDurationSec.toFixed(1)}s) · ${engineLabel} · ${
          result.hasAudio ? 'Audio & Music Merged (AAC)' : 'Silent Video'
        }`,
      );
      downloadBlob(result.blob, sanitizeFilename(activeProject.title, 'mp4'));
      notify(
        result.hasAudio
          ? `MP4 rendered with ${result.sceneCount} selected scenes and merged audio!`
          : `MP4 rendered with ${result.sceneCount} selected scenes.`,
        'success',
      );
    } catch (err) {
      if (cancelRenderRef.current || (err instanceof Error && err.message === 'CANCELLED')) {
        notify('MP4 rendering cancelled.', 'info');
      } else {
        setRenderError(err instanceof Error ? err.message : 'MP4 video rendering failed.');
      }
    } finally {
      setRendering(false);
    }
  };

  const handleSaveVideoToLibrary = async () => {
    if (!exportedBlob || !activeProject) return;
    setSavingToLibrary(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not encode video asset.'));
        reader.readAsDataURL(exportedBlob);
      });
      const fileName = sanitizeFilename(activeProject.title, 'mp4');
      await saveMediaAsset({
        id: `vid_${activeProject.id}_${Date.now()}`,
        projectId: activeProject.id,
        kind: 'video',
        mimeType: 'video/mp4',
        name: fileName,
        dataUrl,
        createdAt: new Date().toISOString(),
      });
      await loadAssets(activeProject.id);
      notify(`Saved "${fileName}" to your Media Library.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not save video to Media Library.', 'error');
    } finally {
      setSavingToLibrary(false);
    }
  };

  return (
    <StudioLayout title="Video Studio">
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Video Studio</h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              Arrange up to {VIDEO_MAX_SCENES} frames, customize scene durations up to 10:00 (600s), attach narration and music, and render an H.264 MP4.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              <span>
                Frames: <strong className="text-slate-900 dark:text-white">{scenes.length}/{VIDEO_MAX_SCENES}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Included: <strong className="text-slate-900 dark:text-white">{includedScenes.length}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span className={isOverDurationLimit ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''}>
                Duration: <strong>{formatDurationClock(totalSec)}</strong> / 10:00
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Encoder: {serverCapabilities.serverFfmpegAvailable ? 'Server Native FFmpeg' : 'Browser FFmpeg.wasm'}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              to="/app/free-audio"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:border-cyan-500/50 whitespace-nowrap"
            >
              <Headphones className="w-3.5 h-3.5 text-cyan-500" />
              <span>Free Audio Library</span>
            </Link>
            {rendering ? (
              <button
                type="button"
                onClick={() => {
                  cancelRenderRef.current = true;
                  terminateActiveFfmpeg();
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-rose-600 text-white whitespace-nowrap"
              >
                <Square className="w-4 h-4" />
                Cancel ({progress.percent}%)
              </button>
            ) : (
              <button
                type="button"
                disabled={!includedScenes.length || isOverDurationLimit}
                onClick={() => void handleRenderMp4()}
                title={
                  isOverDurationLimit
                    ? 'Total duration exceeds 10:00. Click Fit to 10:00 or shorten frames first.'
                    : 'Render & Export MP4'
                }
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
              >
                <Film className="w-4 h-4" />
                Render & Export MP4 ({includedScenes.length})
              </button>
            )}
          </div>
        </div>

        {isOverDurationLimit && (
          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-amber-500/50 bg-amber-500/10 text-sm text-amber-900 dark:text-amber-100">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">
                  Estimated video length ({formatDurationClock(totalSec)} · {totalSec}s) exceeds the 10:00 (600s) limit
                </div>
                <p className="text-xs opacity-90 mt-0.5">
                  Rendering is paused until total included duration is 10:00 or under. Exclude frames, reduce individual seconds, or auto-fit below.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleFitToMaxDuration}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-amber-600 hover:bg-amber-700 text-white whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Fit to 10:00
            </button>
          </div>
        )}

        {renderError && (
          <div className="p-4 rounded-xl border border-rose-500/40 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-200">
            {renderError}
          </div>
        )}

        {rendering && (
          <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-2">
            <div className="flex items-center justify-between text-xs tabular-nums">
              <span className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-200">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-500" />
                {progress.message}
              </span>
              <span className="font-semibold text-slate-900 dark:text-white">{progress.percent}%</span>
            </div>
            <div className="h-2 rounded-full bg-slate-200 dark:bg-[#0B0F19] overflow-hidden">
              <div
                className="h-full bg-indigo-600 transition-all"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Encoding via {progress.engine === 'server' ? 'Server Native FFmpeg' : 'Browser FFmpeg.wasm fallback'} — all {includedScenes.length} selected scenes and audio tracks merge frame-accurately.
            </p>
          </div>
        )}

        {/* Complete Sequence Filmstrip Preview */}
        <section className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-slate-900 dark:text-white tabular-nums">
              Final Video Sequence Preview ({includedScenes.length} of {scenes.length} selected · {formatDurationClock(totalSec)} / 10:00)
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Only frames shown in this strip will be rendered into the final MP4. Click any frame to jump.
            </div>
          </div>

          {includedScenes.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] py-6 text-center text-xs text-slate-500 dark:text-slate-400">
              No frames selected for video. Check “Include” on any scene below or add new image frames.
            </div>
          ) : (
            <div className="flex gap-2.5 overflow-x-auto pb-1.5">
              {includedScenes.map((sc, idx) => {
                const imgUrl = sc.mediaAssetId ? imageMap.get(sc.mediaAssetId) : undefined;
                const entry = timelineMeta.entries[idx];
                const isActive = idx === safePreviewIdx;
                const hasClip = Boolean(sc.audioAssetId && audioAssets.some((a) => a.id === sc.audioAssetId));
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => {
                      stopLivePreview();
                      setPreviewIdx(idx);
                    }}
                    className={`w-36 shrink-0 text-left rounded-xl border overflow-hidden transition-all ${
                      isActive
                        ? 'border-indigo-500 ring-2 ring-indigo-500/35 bg-indigo-500/5'
                        : 'border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] hover:border-cyan-500/50'
                    }`}
                  >
                    <div className="aspect-video bg-slate-900 relative overflow-hidden flex items-center justify-center">
                      {imgUrl ? (
                        <img src={imgUrl} alt={sc.title} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                      ) : (
                        <ImageIcon className="w-5 h-5 text-slate-500" />
                      )}
                      <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-slate-950/80 text-[10px] font-semibold text-white tabular-nums">
                        #{idx + 1}
                      </span>
                      <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-slate-950/80 text-[10px] text-slate-100 tabular-nums">
                        {(entry?.durationSec ?? sanitizeDurationSec(sc.durationSec, 6)).toFixed(1)}s
                      </span>
                      {hasClip && (
                        <span
                          className="absolute top-1 right-1 p-1 rounded bg-slate-950/80 text-cyan-400"
                          title="Narration audio attached"
                        >
                          <Volume2 className="w-2.5 h-2.5" />
                        </span>
                      )}
                    </div>
                    <div className="px-2 py-1.5 text-[11px] font-medium text-slate-800 dark:text-slate-200 truncate">
                      {sc.title || `Scene ${sc.sceneNumber}`}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <div className="grid lg:grid-cols-12 gap-6">
          {/* Preview Canvas & Settings */}
          <div className="lg:col-span-6 space-y-4">
            <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                <span>
                  Frame {includedScenes.length ? safePreviewIdx + 1 : 0} of {includedScenes.length} · {settings.aspectRatio}
                </span>
                <span>
                  Total: ~{totalSec}s · Audio: {scenesWithAudioCount}/{includedScenes.length}
                  {hasFullStoryAudio ? ' + Full-Story' : ''}
                </span>
              </div>

              <div className="rounded-xl overflow-hidden bg-slate-950 flex items-center justify-center max-h-[360px]">
                <canvas ref={previewCanvasRef} className="max-w-full max-h-[360px] object-contain" />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={includedScenes.length <= 1 || safePreviewIdx === 0}
                    onClick={() => {
                      stopLivePreview();
                      setPreviewIdx((p) => Math.max(0, p - 1));
                    }}
                    aria-label="Previous frame"
                    className="p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:border-indigo-500/50 disabled:opacity-35"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => (isPlayingPreview ? stopLivePreview() : startLivePreview(0))}
                    disabled={!includedScenes.length}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
                  >
                    {isPlayingPreview ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    {isPlayingPreview ? 'Stop Preview' : 'Play Sequence with Audio'}
                  </button>
                  <button
                    type="button"
                    disabled={includedScenes.length <= 1 || safePreviewIdx >= includedScenes.length - 1}
                    onClick={() => {
                      stopLivePreview();
                      setPreviewIdx((p) => Math.min(includedScenes.length - 1, p + 1));
                    }}
                    aria-label="Next frame"
                    className="p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:border-indigo-500/50 disabled:opacity-35"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  H.264 MP4 + 44.1 kHz AAC audio
                </span>
              </div>

              {exportedVideoUrl && (
                <div className="pt-3 border-t border-slate-200 dark:border-[#242B3D] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                    <span className="inline-flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      MP4 Ready — {exportedSummary}
                    </span>
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        disabled={savingToLibrary}
                        onClick={() => void handleSaveVideoToLibrary()}
                        className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 underline disabled:opacity-50"
                      >
                        <Film className="w-3.5 h-3.5" />
                        {savingToLibrary ? 'Saving...' : 'Save to Media Library'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          exportedBlob && downloadBlob(exportedBlob, sanitizeFilename(activeProject.title, 'mp4'))
                        }
                        className="inline-flex items-center gap-1 underline"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download MP4
                      </button>
                    </div>
                  </div>
                  <video src={exportedVideoUrl} controls className="w-full rounded-lg max-h-64 bg-black" />
                </div>
              )}
            </div>

            {/* Format, Transitions, Full-Story Audio & Background Music */}
            <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Aspect Ratio
                </label>
                <select
                  value={settings.aspectRatio}
                  onChange={(e) => updateSettings({ aspectRatio: e.target.value as VideoSettings['aspectRatio'] })}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                >
                  <option value="16:9">16:9 Landscape (1280×720)</option>
                  <option value="9:16">9:16 Vertical (720×1280)</option>
                  <option value="1:1">1:1 Square (720×720)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Scene Transition
                </label>
                <select
                  value={settings.transition}
                  onChange={(e) => updateSettings({ transition: e.target.value as VideoSettings['transition'] })}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                >
                  <option value="fade">Smooth Crossfade</option>
                  <option value="slide">Horizontal Slide</option>
                  <option value="cut">Hard Cut</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Narration Audio Mix Mode
                </label>
                <select
                  value={settings.audioMixMode || 'both'}
                  onChange={(e) =>
                    updateSettings({
                      audioMixMode: e.target.value as VideoSettings['audioMixMode'],
                    })
                  }
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                >
                  <option value="both">Both (Per-Scene + Full-Story)</option>
                  <option value="per_scene">Per-Scene Narration Only</option>
                  <option value="full_story">Full-Story Master Track Only</option>
                </select>
              </div>

              <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-200 sm:pt-4">
                <input
                  type="checkbox"
                  checked={settings.autoFitDurations !== false}
                  onChange={(e) => updateSettings({ autoFitDurations: e.target.checked })}
                  className="accent-indigo-600 mt-0.5"
                />
                <span>
                  Auto-extend frames to fit narration
                  <span className="block text-[10px] text-slate-500">
                    Uncheck to lock exact manual durations
                  </span>
                </span>
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={settings.showCaptions}
                  onChange={(e) => updateSettings({ showCaptions: e.target.checked })}
                  className="accent-indigo-600"
                />
                Burn-in Narration Captions
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={settings.showTextOverlay}
                  onChange={(e) => updateSettings({ showTextOverlay: e.target.checked })}
                  className="accent-indigo-600"
                />
                Show Scene Title Overlay
              </label>

              {/* Full-Story Master Narration Track */}
              <div className="sm:col-span-2 pt-3 border-t border-slate-200 dark:border-[#242B3D] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-medium text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                    <Volume2 className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Full-Story Master Narration Track</span>
                  </div>
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] cursor-pointer hover:border-indigo-500/50">
                    <Upload className="w-3 h-3" />
                    Upload Narration
                    <input
                      type="file"
                      accept="audio/*"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadAudioFile(f, { kind: 'full_story' });
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                  </label>
                </div>
                <select
                  value={settings.fullStoryAudioAssetId || ''}
                  onChange={(e) => void handleSelectAudioOption(e.target.value, { kind: 'full_story' })}
                  className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                >
                  <option value="">None (use per-scene narration clips only)</option>
                  {audioAssets.length > 0 && (
                    <optgroup label="Project Audio">
                      {audioAssets.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {libraryAudioAssets.length > 0 && (
                    <optgroup label="Free Audio Library (One-Click Import)">
                      {libraryAudioAssets.map((a) => (
                        <option key={a.id} value={`${LIB_PREFIX}${a.id}`}>
                          Import: {a.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                {libraryAudioAssets.length === 0 && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Tip: Create reusable clips in{' '}
                    <Link to="/app/free-audio" className="text-cyan-600 dark:text-cyan-400 hover:underline">
                      Free Audio Generator
                    </Link>{' '}
                    to import them here in one click.
                  </p>
                )}
              </div>

              {/* Background Music */}
              <div className="sm:col-span-2 pt-3 border-t border-slate-200 dark:border-[#242B3D] flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs font-medium text-slate-800 dark:text-slate-200 flex items-center gap-1.5 min-w-0">
                  <Music className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
                  <span className="truncate">Music: {settings.bgMusicName || 'None'}</span>
                </div>
                <div className="flex items-center gap-3">
                  <label className="text-xs text-slate-500 tabular-nums">
                    Vol {Math.round((settings.bgMusicVolume ?? 0.25) * 100)}%
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={settings.bgMusicVolume ?? 0.25}
                      onChange={(e) => updateSettings({ bgMusicVolume: Number(e.target.value) })}
                      className="ml-2 w-20 accent-indigo-600 align-middle"
                    />
                  </label>
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] cursor-pointer hover:border-cyan-500/50">
                    <Upload className="w-3.5 h-3.5" />
                    Upload Music
                    <input
                      type="file"
                      accept="audio/*"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadAudioFile(f, { kind: 'music' });
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>
              {/* Collapsible Advanced Rendering Settings */}
              <div className="sm:col-span-2 pt-3 border-t border-slate-200 dark:border-[#242B3D]">
                <button
                  type="button"
                  onClick={() => setShowAdvancedRender((v) => !v)}
                  className="w-full flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-200 hover:text-indigo-500"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Advanced Rendering Settings</span>
                  </span>
                  {showAdvancedRender ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
                {showAdvancedRender && (
                  <div className="mt-3 grid sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 dark:border-[#242B3D]">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Rendering Engine
                      </label>
                      <select
                        value={settings.renderEngine || 'auto'}
                        onChange={(e) =>
                          updateSettings({ renderEngine: e.target.value as VideoSettings['renderEngine'] })
                        }
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                      >
                        <option value="auto">
                          Auto ({serverCapabilities.serverFfmpegAvailable ? 'Server Native FFmpeg' : 'Browser Fallback'})
                        </option>
                        <option value="server">Server Native FFmpeg Only</option>
                        <option value="browser">Browser FFmpeg.wasm Only</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Output Quality
                      </label>
                      <select
                        value={settings.resolutionPreset || '720p'}
                        onChange={(e) =>
                          updateSettings({ resolutionPreset: e.target.value as VideoSettings['resolutionPreset'] })
                        }
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                      >
                        <option value="720p">720p HD (Recommended for 10 min)</option>
                        <option value="1080p">1080p Full HD</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Frame Rate
                      </label>
                      <select
                        value={String(settings.fps || 24)}
                        onChange={(e) => updateSettings({ fps: Number(e.target.value) === 30 ? 30 : 24 })}
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                      >
                        <option value="24">24 fps (Cinema)</option>
                        <option value="30">30 fps (Smooth)</option>
                      </select>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right Scene Timeline & Full Management */}
          <div className="lg:col-span-6 rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white tabular-nums">
                Scenes & Frames ({includedScenes.length} included · {scenes.length}/{VIDEO_MAX_SCENES} total)
              </h2>
              <div className="flex flex-wrap items-center gap-1.5">
                <label className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:border-cyan-500/60 cursor-pointer whitespace-nowrap">
                  <Images className="w-3 h-3 text-cyan-500" />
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
                  disabled={scenes.length >= VIDEO_MAX_SCENES}
                  onClick={addBlankScene}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add Scene</span>
                </button>
              </div>
            </div>

            {scenes.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pb-2 border-b border-slate-200 dark:border-[#242B3D]">
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setAllIncluded(true)}
                    className="text-cyan-600 dark:text-cyan-400 hover:underline font-medium"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() => setAllIncluded(false)}
                    className="text-slate-500 hover:underline font-medium"
                  >
                    Deselect All
                  </button>
                  <span className="text-slate-300 dark:text-slate-700">|</span>
                  {(['all', 'included', 'excluded'] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setSceneFilter(f)}
                      className={`capitalize ${
                        sceneFilter === f
                          ? 'text-indigo-600 dark:text-cyan-400 font-semibold underline'
                          : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  {preShuffleOrder && (
                    <button
                      type="button"
                      onClick={handleUndoShuffle}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    >
                      <Undo2 className="w-3 h-3" />
                      Undo
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={scenes.length < 2}
                    onClick={handleShuffleScenes}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:border-indigo-500/60 disabled:opacity-40"
                  >
                    <Shuffle className="w-3 h-3" />
                    Shuffle
                  </button>
                </div>
              </div>
            )}

            {scenes.length === 0 ? (
              <div className="py-10 text-center space-y-3">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No frames yet. Add a blank scene or upload multiple images to build your video timeline.
                </p>
              </div>
            ) : filteredScenes.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No {sceneFilter} scenes in this project.{' '}
                <button type="button" onClick={() => setSceneFilter('all')} className="text-indigo-500 underline">
                  Show All
                </button>
              </div>
            ) : (
              <div className="space-y-3 max-h-[680px] overflow-y-auto pr-1">
                {filteredScenes.map((sc) => {
                  const idx = scenes.findIndex((origin) => origin.id === sc.id);
                  const included = isSceneIncluded(sc);
                  const entry = entryBySceneId.get(sc.id);
                  const imgUrl = sc.mediaAssetId ? imageMap.get(sc.mediaAssetId) : undefined;
                  const includedPos = included ? includedScenes.findIndex((s) => s.id === sc.id) : -1;
                  const isActivePreview = included && includedPos === safePreviewIdx;
                  const isDropTarget = dragOverSceneId === sc.id && dragSceneId !== sc.id;
                  const isExpanded = expandedEditId === sc.id;
                  const hasClip = Boolean(sc.audioAssetId && audioAssets.some((a) => a.id === sc.audioAssetId));

                  return (
                    <div
                      key={sc.id}
                      draggable
                      onDragStart={(e) => {
                        setDragSceneId(sc.id);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', sc.id);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragOverSceneId !== sc.id) setDragOverSceneId(sc.id);
                      }}
                      onDragLeave={() => {
                        if (dragOverSceneId === sc.id) setDragOverSceneId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const fromId = dragSceneId || e.dataTransfer.getData('text/plain');
                        reorderByDrop(fromId, sc.id);
                        setDragSceneId(null);
                        setDragOverSceneId(null);
                      }}
                      onDragEnd={() => {
                        setDragSceneId(null);
                        setDragOverSceneId(null);
                      }}
                      onClick={() => {
                        if (included && includedPos >= 0) {
                          stopLivePreview();
                          setPreviewIdx(includedPos);
                        }
                      }}
                      className={`p-3 rounded-xl border space-y-2.5 transition-all cursor-pointer ${
                        isDropTarget
                          ? 'border-cyan-500 ring-2 ring-cyan-500/30 bg-cyan-500/5'
                          : isActivePreview
                            ? 'border-indigo-500 bg-indigo-500/5'
                            : 'border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]'
                      } ${included ? '' : 'opacity-60'}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span
                            title="Drag to reorder"
                            onClick={(e) => e.stopPropagation()}
                            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-grab active:cursor-grabbing shrink-0"
                          >
                            <GripVertical className="w-4 h-4" />
                          </span>
                          <input
                            type="checkbox"
                            checked={included}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => updateScene(sc.id, { includeInVideo: e.target.checked })}
                            aria-label={`Include ${sc.title} in video`}
                            title="Include this frame in final video"
                            className="accent-indigo-600 shrink-0"
                          />
                          <div className="w-12 h-8 rounded bg-slate-900 overflow-hidden shrink-0 flex items-center justify-center border border-slate-200 dark:border-[#242B3D]">
                            {imgUrl ? (
                              <img src={imgUrl} alt="" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                            ) : (
                              <ImageIcon className="w-3.5 h-3.5 text-slate-500" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                              {String(sc.sceneNumber).padStart(2, '0')}. {sc.title || 'Untitled Scene'}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {included && entry
                                ? `${entry.startSec.toFixed(1)}s – ${entry.endSec.toFixed(1)}s · `
                                : 'Excluded · '}
                              {hasClip ? 'Audio attached' : 'No audio'}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => duplicateScene(sc.id)}
                            title="Duplicate frame"
                            aria-label={`Duplicate ${sc.title}`}
                            className="p-1 text-slate-500 hover:text-indigo-500"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setExpandedEditId(isExpanded ? null : sc.id)}
                            title={isExpanded ? 'Close editor' : 'Edit title, narration & dialogue'}
                            aria-label={`Edit ${sc.title}`}
                            className={`p-1 rounded ${
                              isExpanded
                                ? 'text-indigo-600 bg-indigo-500/15'
                                : 'text-slate-500 hover:text-indigo-500'
                            }`}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveScene(idx, -1)}
                            disabled={idx === 0}
                            aria-label="Move frame up"
                            className="p-1 text-slate-500 hover:text-slate-800 dark:hover:text-white disabled:opacity-30"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveScene(idx, 1)}
                            disabled={idx === scenes.length - 1}
                            aria-label="Move frame down"
                            className="p-1 text-slate-500 hover:text-slate-800 dark:hover:text-white disabled:opacity-30"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteScene(sc)}
                            aria-label={`Delete ${sc.title}`}
                            className="p-1 text-slate-500 hover:text-rose-500"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Inline Edit Panel */}
                      {isExpanded && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="p-2.5 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] space-y-2"
                        >
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-0.5">Frame Title</label>
                            <input
                              value={sc.title}
                              onChange={(e) => updateScene(sc.id, { title: e.target.value })}
                              className="w-full px-2 py-1 text-xs rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                              Narration / Caption Text
                            </label>
                            <textarea
                              rows={2}
                              value={sc.narration}
                              onChange={(e) => updateScene(sc.id, { narration: e.target.value })}
                              placeholder="Caption displayed on screen for this frame..."
                              className="w-full px-2 py-1 text-xs rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-slate-500 mb-0.5">Dialogue</label>
                            <input
                              value={sc.dialogue}
                              onChange={(e) => updateScene(sc.id, { dialogue: e.target.value })}
                              className="w-full px-2 py-1 text-xs rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                            />
                          </div>
                        </div>
                      )}

                      {/* Duration & Frame Image Controls */}
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-500">
                            {settings.autoFitDurations !== false ? 'Min s:' : 'Sec:'}
                          </span>
                          <input
                            type="number"
                            min={SCENE_MIN_DURATION_SEC}
                            max={SCENE_MAX_DURATION_SEC}
                            step={0.5}
                            value={sanitizeDurationSec(sc.durationSec, 6)}
                            onChange={(e) => updateScene(sc.id, { durationSec: sanitizeDurationSec(e.target.value, 6) })}
                            className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] tabular-nums"
                          />
                        </div>

                        <div className="flex items-center gap-1.5">
                          <label className="inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] cursor-pointer hover:border-cyan-500/50">
                            <Upload className="w-3 h-3" />
                            <span>{sc.mediaAssetId ? 'Replace Image' : 'Add Image'}</span>
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) void handleUploadSceneFrame(sc.id, f);
                                e.target.value = '';
                              }}
                              className="hidden"
                            />
                          </label>
                          {sc.mediaAssetId && (
                            <button
                              type="button"
                              onClick={() => updateScene(sc.id, { mediaAssetId: undefined })}
                              title="Remove image"
                              aria-label="Remove frame image"
                              className="p-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-500 hover:text-rose-500"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Scene Audio Selector with Free Audio Library Import */}
                      <div onClick={(e) => e.stopPropagation()} className="flex items-center gap-2">
                        <select
                          value={sc.audioAssetId || ''}
                          onChange={(e) =>
                            void handleSelectAudioOption(e.target.value, { kind: 'scene', sceneId: sc.id })
                          }
                          className="flex-1 min-w-0 px-2 py-1 text-xs rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-900 dark:text-white"
                        >
                          <option value="">No scene narration attached</option>
                          {audioAssets.length > 0 && (
                            <optgroup label="Project Audio">
                              {audioAssets.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {libraryAudioAssets.length > 0 && (
                            <optgroup label="Free Audio Library (One-Click Import)">
                              {libraryAudioAssets.map((a) => (
                                <option key={a.id} value={`${LIB_PREFIX}${a.id}`}>
                                  Import: {a.name}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                        <label
                          title="Upload narration audio for this frame"
                          className="inline-flex items-center px-2 py-1 text-xs rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] cursor-pointer shrink-0 hover:border-indigo-500/50"
                        >
                          <Upload className="w-3 h-3" />
                          <input
                            type="file"
                            accept="audio/*"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void handleUploadAudioFile(f, { kind: 'scene', sceneId: sc.id });
                              e.target.value = '';
                            }}
                            className="hidden"
                          />
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {cropQueue[0] && (
        <ImageCropAdjustModal
          file={cropQueue[0].file}
          title={cropQueue[0].targetSceneId ? 'Crop & Adjust Frame Image' : 'Crop & Adjust New Video Frame'}
          queueLabel={
            cropQueueTotal > 1
              ? `Image ${cropQueueTotal - cropQueue.length + 1} of ${cropQueueTotal}`
              : undefined
          }
          defaultAspect={settings.aspectRatio as AspectPreset}
          onCancel={() => {
            setCropQueue([]);
            setCropQueueTotal(0);
          }}
          onSkip={cropQueue.length > 1 ? advanceCropQueue : undefined}
          onApply={handleApplyCroppedImage}
        />
      )}
    </StudioLayout>
  );
}
