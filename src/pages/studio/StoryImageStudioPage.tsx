import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Crop,
  Download,
  FlipHorizontal,
  FlipVertical,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Sparkles,
  Square,
  Upload,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { StudioLayout } from '../../components/StudioLayout';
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
  ADVANCED_RESOLUTION_OPTIONS,
  AI_HORDE_FREE_RETRY_PRESET,
  AiHordeClientError,
  FREE_ASPECT_SIZES,
  FREE_DEFAULT_SAMPLER,
  FREE_DEFAULT_STEPS,
  fetchAiHordeModels,
  fetchAiHordeQuota,
  generateImageWithAiHorde,
  isSafeUserImageUrl,
  type AiHordeAspectRatio,
  type AiHordeModelInfo,
  type AiHordeProgressUpdate,
  type AiHordeQuotaInfo,
  type AiHordeSuggestedConfig,
} from '../../lib/aiHordeClient';
import { downloadBlob, sanitizeFilename } from '../../lib/exporters';
import { saveMediaAsset } from '../../lib/mediaDb';
import {
  StockImageSearchPanel,
  type SelectedStockImagePayload,
} from '../../components/StockImageSearchPanel';
import { StockImageAttributionBadge } from '../../components/StockImageAttributionBadge';
import type { QuotaSnapshot, StockImageAttribution } from '../../types/storyframe';

const STYLE_OPTIONS = [
  'Editorial Illustration',
  'Watercolor Storybook',
  'Graphic Novel Ink',
  'Cinematic Concept Art',
  'Isometric Vector Print',
  'Digital Painting',
  'Soft Anime Illustration',
  'None',
];

const ASPECT_OPTIONS: Array<'16:9' | '1:1' | '4:3' | '3:4' | '9:16'> = [
  '16:9',
  '1:1',
  '4:3',
  '3:4',
  '9:16',
];

export function StoryImageStudioPage() {
  const { activeProject } = useProjects();
  const { notify } = useToast();
  const {
    providers,
    models: allModels,
    vaultStatuses,
    usageSnapshots,
    updateVaultStatus,
    updateQuotaSnapshot,
  } = useProviderData();

  const [selectedModelKey, setSelectedModelKey] = useState(makeModelKey('aihorde', 'auto'));
  const [prompt, setPrompt] = useState('');
  const [style, setStyle] = useState('Editorial Illustration');
  const [aspectRatio, setAspectRatio] = useState<AiHordeAspectRatio>('1:1');
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Advanced settings (free-tier defaults: 512x512, 20 steps, k_euler, allow_downgrade=true)
  const [negativePrompt, setNegativePrompt] = useState('');
  const [hordeModel, setHordeModel] = useState('auto');
  const [advancedResId, setAdvancedResId] = useState('free-default');
  const [steps, setSteps] = useState(FREE_DEFAULT_STEPS);
  const [cfgScale, setCfgScale] = useState(7);
  const [samplerName, setSamplerName] = useState(FREE_DEFAULT_SAMPLER);
  const [allowDowngrade, setAllowDowngrade] = useState(true);
  const [seed, setSeed] = useState('');
  const [resolution, setResolution] = useState('1K');

  // AI Horde live state
  const [hordeQuota, setHordeQuota] = useState<AiHordeQuotaInfo | null>(null);
  const [hordeModels, setHordeModels] = useState<AiHordeModelInfo[]>([]);
  const [hordeModelsLive, setHordeModelsLive] = useState<boolean>(false);
  const [hordeModelsLoading, setHordeModelsLoading] = useState<boolean>(false);
  const [hordeTotalWorkers, setHordeTotalWorkers] = useState<number>(0);
  const [jobState, setJobState] = useState<AiHordeProgressUpdate>({
    phase: 'idle',
    queuePosition: null,
    waitTimeSec: null,
    isPossible: true,
  });
  const [jobError, setJobError] = useState<string | null>(null);
  const [recoveryInfo, setRecoveryInfo] = useState<{
    code?: string;
    message: string;
    requiredKudos?: number;
    suggestedConfig: AiHordeSuggestedConfig;
  } | null>(null);
  const [generating, setGenerating] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // Studio mode tab: AI generation vs free stock image search
  const [studioTab, setStudioTab] = useState<'generate' | 'search'>('generate');

  // Gallery & editor
  const [gallery, setGallery] = useState<
    Array<{ url: string; meta: string; promptUsed: string; attribution?: StockImageAttribution }>
  >([]);
  const [activeImageUrl, setActiveImageUrl] = useState<string | null>(null);
  const [activeAttribution, setActiveAttribution] = useState<StockImageAttribution | null>(null);
  const [importUrl, setImportUrl] = useState('');
  const [pendingUploadFile, setPendingUploadFile] = useState<File | null>(null);
  const [imageLoadError, setImageLoadError] = useState(false);

  // Lightweight canvas editor controls
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rotation, setRotation] = useState(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [saturation, setSaturation] = useState(100);
  const [cropPreset, setCropPreset] = useState<'original' | '1:1' | '16:9' | '4:3'>('original');
  const [exportFormat, setExportFormat] = useState<'png' | 'jpeg' | 'webp'>('png');
  const [showEditorTools, setShowEditorTools] = useState(false);

  const imageModels = allModels.filter((m) => m.task === 'image');
  const parsedSel = parseModelKey(selectedModelKey);
  const isAiHorde = parsedSel.provider === 'aihorde';
  const activeModel =
    imageModels.find((m) => m.provider === parsedSel.provider && m.id === parsedSel.modelId) ||
    imageModels[0];
  const providerVault = activeModel
    ? vaultStatuses.find((v) => v.provider === activeModel.provider)
    : undefined;
  const providerReady = isAiHorde || Boolean(providerVault?.verified);

  const refreshHordeModels = async (force = false) => {
    setHordeModelsLoading(true);
    try {
      const res = await fetchAiHordeModels(force);
      const active = (res.models || []).filter((m) => m.count > 0);
      setHordeModels(active);
      setHordeModelsLive(res.live);
      setHordeTotalWorkers(res.totalWorkers || active.reduce((acc, m) => acc + m.count, 0));
      setHordeModel((current) =>
        current !== 'auto' && !active.some((m) => m.name === current) ? 'auto' : current,
      );
    } catch {
      setHordeModelsLive(false);
      setHordeTotalWorkers(0);
    } finally {
      setHordeModelsLoading(false);
    }
  };

  useEffect(() => {
    void fetchAiHordeQuota()
      .then((q) => setHordeQuota(q))
      .catch(() => {});
    void refreshHordeModels(false);
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Pre-fill prompt helper from active story project if blank
  useEffect(() => {
    if (!prompt && activeProject?.scenes?.[0]?.imagePrompt) {
      setPrompt(activeProject.scenes[0].imagePrompt);
    }
  }, [activeProject?.id]);

  // Redraw canvas whenever active image or edits change
  useEffect(() => {
    setImageLoadError(false);
    if (!activeImageUrl || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      let sx = 0;
      let sy = 0;
      let sw = img.width;
      let sh = img.height;

      if (cropPreset !== 'original') {
        const targetRatio = cropPreset === '1:1' ? 1 : cropPreset === '16:9' ? 16 / 9 : 4 / 3;
        const srcRatio = img.width / img.height;
        if (srcRatio > targetRatio) {
          sw = img.height * targetRatio;
          sx = (img.width - sw) / 2;
        } else {
          sh = img.width / targetRatio;
          sy = (img.height - sh) / 2;
        }
      }

      const rotated90 = rotation % 180 !== 0;
      canvas.width = rotated90 ? sh : sw;
      canvas.height = rotated90 ? sw : sh;

      ctx.save();
      ctx.filter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`;
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((rotation * Math.PI) / 180);
      ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
      ctx.drawImage(img, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);
      ctx.restore();
    };
    img.onerror = () => setImageLoadError(true);
    img.src = activeImageUrl;
  }, [activeImageUrl, rotation, flipH, flipV, brightness, contrast, saturation, cropPreset]);

  const resetEdits = () => {
    setRotation(0);
    setFlipH(false);
    setFlipV(false);
    setBrightness(100);
    setContrast(100);
    setSaturation(100);
    setCropPreset('original');
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleGenerate = async (
    e?: React.FormEvent,
    overrideConfig?: AiHordeSuggestedConfig,
  ) => {
    e?.preventDefault();
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt || !activeModel) return;

    setJobError(null);
    setRecoveryInfo(null);
    setGenerating(true);

    if (isAiHorde) {
      const selectedRes = ADVANCED_RESOLUTION_OPTIONS.find((o) => o.id === advancedResId);
      const useAspect = overrideConfig?.aspectRatio ?? aspectRatio;
      const useWidth = overrideConfig
        ? overrideConfig.width
        : selectedRes && selectedRes.width > 0
          ? selectedRes.width
          : FREE_ASPECT_SIZES[useAspect].width;
      const useHeight = overrideConfig
        ? overrideConfig.height
        : selectedRes && selectedRes.height > 0
          ? selectedRes.height
          : FREE_ASPECT_SIZES[useAspect].height;
      const useSteps = overrideConfig?.steps ?? steps;
      const useSampler = overrideConfig?.samplerName ?? samplerName;
      const useModel = overrideConfig?.model ?? hordeModel;
      const useAllowDowngrade = overrideConfig?.allowDowngrade ?? allowDowngrade;

      if (overrideConfig) {
        setAspectRatio(overrideConfig.aspectRatio);
        setAdvancedResId('free-default');
        setSteps(overrideConfig.steps);
        setSamplerName(overrideConfig.samplerName);
        setHordeModel(overrideConfig.model);
        setAllowDowngrade(overrideConfig.allowDowngrade);
      }

      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const result = await generateImageWithAiHorde({
          prompt: cleanPrompt,
          negativePrompt: negativePrompt.trim() || undefined,
          style,
          aspectRatio: useAspect,
          width: useWidth,
          height: useHeight,
          model: useModel,
          steps: useSteps,
          cfgScale,
          samplerName: useSampler,
          allowDowngrade: useAllowDowngrade,
          seed: seed.trim() || undefined,
          signal: controller.signal,
          onProgress: (update) => {
            setJobState(update);
            if (update.quota) setHordeQuota(update.quota);
          },
        });
        setHordeQuota(result.quota);
        setGallery((prev) => [
          {
            url: result.dataUrl,
            meta: `AI Horde · ${result.model} · ${useWidth}×${useHeight}${result.seed ? ` · seed ${result.seed}` : ''}`,
            promptUsed: cleanPrompt,
          },
          ...prev,
        ]);
        setActiveImageUrl(result.dataUrl);
        resetEdits();
        notify('Image generated via AI Horde (free).', 'success');
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          setJobState({
            phase: 'cancelled',
            queuePosition: null,
            waitTimeSec: null,
            isPossible: true,
            message: 'Generation cancelled.',
          });
          notify('Generation cancelled.', 'info');
        } else if (err instanceof AiHordeClientError) {
          const isUnavailable = err.code === 'NO_WORKERS';
          const needsRecovery = Boolean(err.suggestedConfig);
          setJobError(needsRecovery ? null : err.message);
          if (needsRecovery && err.suggestedConfig) {
            setRecoveryInfo({
              code: err.code,
              message: err.message,
              requiredKudos: err.requiredKudos,
              suggestedConfig: err.suggestedConfig,
            });
          }
          setJobState({
            phase: isUnavailable ? 'unavailable' : 'failed',
            queuePosition: null,
            waitTimeSec: null,
            isPossible: !isUnavailable,
            message: err.message,
          });
          notify(
            isUnavailable
              ? 'No active AI Horde workers match that selection.'
              : err.code === 'INSUFFICIENT_KUDOS'
                ? 'Request exceeded the free AI Horde budget. Use the lower-cost retry card.'
                : err.message,
            'error',
          );
        } else {
          const msg = err instanceof Error ? err.message : 'AI Horde generation failed.';
          setJobError(msg);
          setJobState({
            phase: 'failed',
            queuePosition: null,
            waitTimeSec: null,
            isPossible: true,
            message: msg,
          });
          notify(msg, 'error');
        }
      } finally {
        abortRef.current = null;
        setGenerating(false);
      }
      return;
    }

    // Optional BYOK image provider path (never silently switches to paid)
    try {
      setJobState({
        phase: 'generating',
        queuePosition: null,
        waitTimeSec: null,
        isPossible: true,
        message: `Generating with ${activeModel.providerName}...`,
      });
      const res = await apiRequest<{
        dataUrl: string;
        provider: string;
        model: string;
        quota?: QuotaSnapshot;
      }>('/api/ai/image', {
        method: 'POST',
        body: {
          prompt: cleanPrompt,
          negativePrompt,
          style,
          aspectRatio,
          resolution,
          provider: activeModel.provider,
          model: activeModel.id,
        },
      });
      updateQuotaSnapshot(res.quota);
      setGallery((prev) => [
        { url: res.dataUrl, meta: `${res.provider} · ${res.model}`, promptUsed: cleanPrompt },
        ...prev,
      ]);
      setActiveImageUrl(res.dataUrl);
      setJobState({
        phase: 'completed',
        queuePosition: null,
        waitTimeSec: null,
        isPossible: true,
        message: 'Image ready.',
      });
      resetEdits();
      notify(`Generated via ${activeModel.providerName}.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Image generation failed.';
      setJobError(msg);
      setJobState({
        phase: 'failed',
        queuePosition: null,
        waitTimeSec: null,
        isPossible: true,
        message: msg,
      });
      notify(msg, 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleUploadLocal = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const err = validateImageUploadFile(file);
    if (err) {
      notify(err, 'error');
      return;
    }
    setPendingUploadFile(file);
  };

  const handleApplyUploadedImage = (result: CroppedImageResult) => {
    setActiveImageUrl(result.dataUrl);
    setGallery((prev) => [
      {
        url: result.dataUrl,
        meta: `Uploaded · ${result.width}×${result.height}`,
        promptUsed: result.name,
      },
      ...prev,
    ]);
    setPendingUploadFile(null);
    resetEdits();
    notify(`Image ready (${result.width}×${result.height}px).`, 'success');
  };

  const handleImportUrl = () => {
    if (!isSafeUserImageUrl(importUrl)) {
      notify('Enter a valid public HTTPS image URL.', 'error');
      return;
    }
    const clean = importUrl.trim();
    setActiveImageUrl(clean);
    setGallery((prev) => [{ url: clean, meta: 'Imported URL', promptUsed: clean }, ...prev]);
    setImportUrl('');
    resetEdits();
  };

  const handleDownloadEdited = () => {
    if (!canvasRef.current) return;
    const mime =
      exportFormat === 'jpeg' ? 'image/jpeg' : exportFormat === 'webp' ? 'image/webp' : 'image/png';
    canvasRef.current.toBlob(
      (blob) => {
        if (blob) {
          downloadBlob(blob, sanitizeFilename(activeProject?.title || 'storyframe-art', exportFormat));
          notify(`Downloaded ${exportFormat.toUpperCase()} image.`, 'success');
        }
      },
      mime,
      0.92,
    );
  };

  const handleSaveToProjectLibrary = async () => {
    if (!activeImageUrl) return;
    const targetProjectId = activeProject?.id || '__media_library__';
    let dataUrl = activeImageUrl;
    if (canvasRef.current) {
      try {
        dataUrl = canvasRef.current.toDataURL('image/png');
      } catch {
        dataUrl = activeImageUrl;
      }
    }
    await saveMediaAsset({
      id: `studio_${targetProjectId}_${Date.now()}`,
      projectId: targetProjectId,
      kind: 'image',
      mimeType: 'image/png',
      name: `art-${Date.now()}.png`,
      dataUrl,
      createdAt: new Date().toISOString(),
    });
    notify(
      activeProject
        ? `Saved image to "${activeProject.title}" and your Media Library.`
        : 'Saved image to your Media Library.',
      'success',
    );
  };

  const handleSelectStockImage = async (payload: SelectedStockImagePayload) => {
    const targetProjectId = activeProject?.id || 'general';
    const metaLabel = `${payload.item.sourceName} · ${payload.item.photographer}`;
    await saveMediaAsset({
      id: `stock_${payload.item.provider}_${payload.item.externalId}_${Date.now()}`,
      projectId: targetProjectId,
      kind: 'image',
      mimeType: payload.mimeType || 'image/jpeg',
      name: `${payload.item.provider}-${payload.item.externalId}.jpg`,
      dataUrl: payload.imageUrl,
      createdAt: new Date().toISOString(),
    });
    setActiveImageUrl(payload.imageUrl);
    setActiveAttribution(payload.attribution);
    setImageLoadError(false);
    resetEdits();
    setGallery((prev) => [
      {
        url: payload.imageUrl,
        meta: metaLabel,
        promptUsed: payload.item.title,
        attribution: payload.attribution,
      },
      ...prev.filter((g) => g.url !== payload.imageUrl),
    ]);
    setStudioTab('generate');
    notify(
      activeProject
        ? `Added ${payload.item.sourceName} image to "${activeProject.title}" and Media Library.`
        : `Added ${payload.item.sourceName} image to your Media Library.`,
      'success',
    );
  };

  const statusTone =
    jobState.phase === 'failed'
      ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
      : jobState.phase === 'completed'
        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
        : jobState.phase === 'cancelled' || jobState.phase === 'unavailable'
          ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
          : 'border-indigo-500/25 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-800 dark:text-indigo-200';

  return (
    <StudioLayout title="Video — Image Creator" domain="video">
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div className="space-y-2">
            <div>
              <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Image Creator</h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                Generate free illustrations with AI Horde, search Pixabay &amp; Unsplash, or upload your own artwork.
              </p>
            </div>
            <VideoStepSwitcher group="scenes" />
          </div>
          {studioTab === 'generate' && isAiHorde && hordeQuota && (
            <div className="text-xs text-slate-600 dark:text-slate-400 font-mono-num shrink-0">
              {hordeQuota.usingByok ? (
                <span>AI Horde BYOK key active</span>
              ) : (
                <span>
                  Free allowance: <strong className="text-slate-900 dark:text-white">{hordeQuota.remaining}</strong> / {hordeQuota.limit} left today
                </span>
              )}
            </div>
          )}
        </div>

        {/* Image Studio Mode Tabs: Generate vs Search */}
        <div
          role="tablist"
          aria-label="Image Studio mode"
          className="inline-flex rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-1 gap-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={studioTab === 'generate'}
            onClick={() => setStudioTab('generate')}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg transition-colors ${
              studioTab === 'generate'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Generate
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={studioTab === 'search'}
            onClick={() => setStudioTab('search')}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg transition-colors ${
              studioTab === 'search'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            Search
          </button>
        </div>

        {studioTab === 'search' ? (
          <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5">
            <StockImageSearchPanel
              initialQuery={prompt.slice(0, 80)}
              defaultAspect={aspectRatio === '1:1' || aspectRatio === '4:3' || aspectRatio === '16:9' || aspectRatio === '9:16' || aspectRatio === '3:4' ? aspectRatio : '16:9'}
              selectLabel="Save to Studio"
              onSelect={handleSelectStockImage}
            />
          </div>
        ) : (
        <div className="grid lg:grid-cols-12 gap-6 items-start">
          {/* Primary Simple Controls */}
          <div className="lg:col-span-5 space-y-4">
            <form
              onSubmit={handleGenerate}
              className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-4"
            >
              <div>
                <label
                  htmlFor="image-prompt"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  Describe your image
                </label>
                <textarea
                  id="image-prompt"
                  rows={4}
                  required
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="A young explorer standing on a cliff overlooking a misty valley at sunrise, warm golden light..."
                  className="w-full px-3 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Style
                  </label>
                  <select
                    value={style}
                    onChange={(e) => setStyle(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-slate-100"
                  >
                    {STYLE_OPTIONS.map((opt) => (
                      <option key={opt}>{opt}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Aspect Ratio
                  </label>
                  <select
                    value={aspectRatio}
                    onChange={(e) => setAspectRatio(e.target.value as typeof aspectRatio)}
                    className="w-full px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-slate-100"
                  >
                    {ASPECT_OPTIONS.map((ar) => (
                      <option key={ar} value={ar}>
                        {isAiHorde ? FREE_ASPECT_SIZES[ar].label : ar}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {isAiHorde && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                  Free preset:{' '}
                  {(() => {
                    const sel = ADVANCED_RESOLUTION_OPTIONS.find((o) => o.id === advancedResId);
                    const w = sel && sel.width > 0 ? sel.width : FREE_ASPECT_SIZES[aspectRatio].width;
                    const h = sel && sel.height > 0 ? sel.height : FREE_ASPECT_SIZES[aspectRatio].height;
                    return `${w}×${h}px · ${steps} steps · ${samplerName} · 1 image`;
                  })()}
                </p>
              )}

              {/* Action Buttons */}
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={generating || !providerReady || !prompt.trim()}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white disabled:opacity-50 transition-colors"
                >
                  {generating ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>{generating ? 'Working...' : 'Generate Image'}</span>
                </button>
                {generating && isAiHorde && (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    Cancel
                  </button>
                )}
              </div>

              {!providerReady && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  Selected provider requires a verified API key. Switch to free AI Horde under Advanced Settings or configure keys in{' '}
                  <Link to="/app/vault" className="underline font-medium">
                    Provider Settings
                  </Link>
                  .
                </p>
              )}

              {/* Recovery Card for insufficient kudos / unavailable workers */}
              {recoveryInfo && (
                <AiHordeRecoveryCard
                  message={recoveryInfo.message}
                  code={recoveryInfo.code}
                  requiredKudos={recoveryInfo.requiredKudos}
                  suggestedConfig={recoveryInfo.suggestedConfig || AI_HORDE_FREE_RETRY_PRESET}
                  retrying={generating}
                  onRetryPreset={(cfg) => void handleGenerate(undefined, cfg)}
                  onDismiss={() => setRecoveryInfo(null)}
                />
              )}

              {/* Live Job Status Banner */}
              {jobState.phase !== 'idle' && !recoveryInfo && (
                <div className={`rounded-lg border px-3 py-2.5 text-xs space-y-1 ${statusTone}`} role="status">
                  <div className="flex items-center justify-between gap-2 font-medium">
                    <span>{formatHordePhaseLabel(jobState.phase)}</span>
                    {jobState.waitTimeSec !== null && jobState.waitTimeSec > 0 && (
                      <span className="font-mono-num">Est. ~{jobState.waitTimeSec}s</span>
                    )}
                  </div>
                  {jobState.message && <p className="opacity-90">{jobState.message}</p>}
                  {jobError && (
                    <div className="pt-1 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => void handleGenerate()}
                        className="underline font-semibold"
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAdvanced(true)}
                        className="underline"
                      >
                        Adjust settings
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Progressive Disclosure: Advanced Settings */}
              <div className="border-t border-slate-200 dark:border-[#242B3D] pt-3">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  aria-expanded={showAdvanced}
                  className="w-full flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                >
                  <span>Advanced Settings (Provider, Model, Seed, Quality)</span>
                  {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>

                {showAdvanced && (
                  <div className="mt-4 space-y-3.5">
                    <ModelSelectWithQuota
                      label="Image Provider"
                      task="image"
                      compact
                      models={allModels}
                      providers={providers}
                      vaultStatuses={vaultStatuses}
                      usageSnapshots={usageSnapshots}
                      value={selectedModelKey}
                      onChange={setSelectedModelKey}
                      onConnected={(status, quota) => {
                        updateVaultStatus(status);
                        updateQuotaSnapshot(quota);
                      }}
                    />

                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Avoid in image (negative prompt)
                      </label>
                      <input
                        value={negativePrompt}
                        onChange={(e) => setNegativePrompt(e.target.value)}
                        placeholder="blurry, watermark, distorted hands..."
                        className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                      />
                    </div>

                    {isAiHorde ? (
                      <>
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                              Active AI Horde Models{' '}
                              {hordeModelsLive ? `(${hordeTotalWorkers} workers online)` : '(unavailable)'}
                            </label>
                            <button
                              type="button"
                              onClick={() => void refreshHordeModels(true)}
                              disabled={hordeModelsLoading}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-50"
                            >
                              <RefreshCw className={`w-3 h-3 ${hordeModelsLoading ? 'animate-spin' : ''}`} />
                              Refresh
                            </button>
                          </div>
                          {hordeModels.length === 0 && !hordeModelsLoading ? (
                            <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                              Live AI Horde worker list is currently unavailable. Click Refresh or use Auto mode once workers are reachable.
                            </p>
                          ) : (
                            <select
                              value={hordeModel}
                              onChange={(e) => {
                                const next = e.target.value;
                                setHordeModel(next);
                                const info = hordeModels.find((m) => m.name === next);
                                if (info?.recommendedSampler) {
                                  setSamplerName(info.recommendedSampler);
                                }
                              }}
                              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                            >
                              <option value="auto">Auto (fastest active worker)</option>
                              {hordeModels.map((m) => (
                                <option key={m.name} value={m.name}>
                                  {m.name} ({m.count} active · ~{m.eta}s)
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        <div>
                          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Optional Resolution Override
                          </label>
                          <select
                            value={advancedResId}
                            onChange={(e) => setAdvancedResId(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                          >
                            {ADVANCED_RESOLUTION_OPTIONS.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                          {ADVANCED_RESOLUTION_OPTIONS.find((o) => o.id === advancedResId)?.requiresHigherBudget && (
                            <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300 leading-relaxed">
                              Resolutions above 576×576 may be downgraded automatically or require an AI Horde account key with kudos during peak demand.
                            </p>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-3 text-xs">
                          <div>
                            <label className="block text-slate-500 mb-1 font-mono-num">Steps: {steps}</label>
                            <input
                              type="range"
                              min={10}
                              max={hordeQuota?.usingByok ? 50 : 30}
                              value={steps}
                              onChange={(e) => setSteps(Number(e.target.value))}
                              className="w-full accent-indigo-600"
                            />
                          </div>
                          <div>
                            <label className="block text-slate-500 mb-1 font-mono-num">CFG: {cfgScale}</label>
                            <input
                              type="range"
                              min={3}
                              max={14}
                              step={0.5}
                              value={cfgScale}
                              onChange={(e) => setCfgScale(Number(e.target.value))}
                              className="w-full accent-indigo-600"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-3 text-xs">
                          <div>
                            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                              Sampler
                            </label>
                            <select
                              value={samplerName}
                              onChange={(e) => setSamplerName(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                            >
                              <option value="k_euler">k_euler (fast, free-friendly)</option>
                              <option value="k_euler_a">k_euler_a (illustrative, free-friendly)</option>
                              <option value="k_lms">k_lms (first-order)</option>
                              <option value="DDIM">DDIM (first-order)</option>
                              <option value="k_dpmpp_2m">k_dpmpp_2m (heavier)</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                              Seed (optional)
                            </label>
                            <input
                              value={seed}
                              onChange={(e) => setSeed(e.target.value)}
                              placeholder="Random"
                              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] font-mono-num"
                            />
                          </div>
                        </div>

                        <label className="flex items-start gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={allowDowngrade}
                            onChange={(e) => setAllowDowngrade(e.target.checked)}
                            className="mt-0.5 accent-indigo-600"
                          />
                          <span>
                            Allow automatic downgrade (recommended) so AI Horde adjusts size or steps instead of rejecting peak-demand free requests.
                          </span>
                        </label>

                        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                          AI Horde uses volunteer community GPUs. Wait times vary with demand and offline models are hidden automatically.
                        </p>
                      </>
                    ) : (
                      <div>
                        <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Resolution
                        </label>
                        <select
                          value={resolution}
                          onChange={(e) => setResolution(e.target.value)}
                          className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                        >
                          {(activeModel?.supportedResolutions || ['1K']).map((r) => (
                            <option key={r}>{r}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </form>

            {/* Upload / Replace / Import */}
            <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-4 space-y-3">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Or use your own image
              </div>
              <label className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1C2232] cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                Upload & Crop PNG / JPEG / WebP
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleUploadLocal}
                  className="hidden"
                />
              </label>
              <div className="flex gap-2">
                <input
                  value={importUrl}
                  onChange={(e) => setImportUrl(e.target.value)}
                  placeholder="https://... public image URL"
                  className="flex-1 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                />
                <button
                  type="button"
                  onClick={handleImportUrl}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232]"
                >
                  Import
                </button>
              </div>
            </div>
          </div>

          {/* Right Preview & Adjustments */}
          <div className="lg:col-span-7 space-y-4">
            <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Preview</h2>
                {activeImageUrl && (
                  <button
                    type="button"
                    onClick={() => setShowEditorTools((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1C2232]"
                  >
                    <Crop className="w-3.5 h-3.5" />
                    {showEditorTools ? 'Hide Adjustments' : 'Adjust & Crop'}
                  </button>
                )}
              </div>

              <div className="min-h-[320px] rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-100 dark:bg-[#0B0F19] flex items-center justify-center p-3 overflow-hidden">
                {activeImageUrl && !imageLoadError ? (
                  <canvas
                    ref={canvasRef}
                    className="max-w-full max-h-[420px] object-contain rounded"
                  />
                ) : (
                  <div className="text-center text-xs text-slate-500 dark:text-slate-400 max-w-xs space-y-2">
                    <ImageIcon className="w-8 h-8 mx-auto opacity-50" />
                    <p>
                      {imageLoadError
                        ? 'This image could not be loaded (check the URL or CORS permissions).'
                        : 'Write a description and click Generate Image, or upload a photo to preview and adjust it here.'}
                    </p>
                  </div>
                )}
              </div>

              {activeImageUrl && showEditorTools && (
                <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-[#242B3D]">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setRotation((r) => (r + 90) % 360)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-slate-200 dark:border-[#242B3D]"
                    >
                      <RotateCw className="w-3.5 h-3.5" /> Rotate
                    </button>
                    <button
                      type="button"
                      onClick={() => setFlipH((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-slate-200 dark:border-[#242B3D]"
                    >
                      <FlipHorizontal className="w-3.5 h-3.5" /> Flip H
                    </button>
                    <button
                      type="button"
                      onClick={() => setFlipV((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-slate-200 dark:border-[#242B3D]"
                    >
                      <FlipVertical className="w-3.5 h-3.5" /> Flip V
                    </button>
                    <select
                      value={cropPreset}
                      onChange={(e) => setCropPreset(e.target.value as typeof cropPreset)}
                      aria-label="Crop aspect ratio"
                      className="px-2 py-1 text-xs rounded-md border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                    >
                      <option value="original">Original Ratio</option>
                      <option value="16:9">16:9</option>
                      <option value="4:3">4:3</option>
                      <option value="1:1">1:1</option>
                    </select>
                    <button
                      type="button"
                      onClick={resetEdits}
                      className="text-xs text-slate-500 hover:underline ml-auto"
                    >
                      Reset
                    </button>
                  </div>

                  <div className="grid sm:grid-cols-3 gap-3 text-xs">
                    <div>
                      <label className="block text-slate-500 mb-1 font-mono-num">
                        Brightness {brightness}%
                      </label>
                      <input
                        type="range"
                        min={50}
                        max={150}
                        value={brightness}
                        onChange={(e) => setBrightness(Number(e.target.value))}
                        className="w-full accent-indigo-600"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-500 mb-1 font-mono-num">
                        Contrast {contrast}%
                      </label>
                      <input
                        type="range"
                        min={50}
                        max={150}
                        value={contrast}
                        onChange={(e) => setContrast(Number(e.target.value))}
                        className="w-full accent-indigo-600"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-500 mb-1 font-mono-num">
                        Saturation {saturation}%
                      </label>
                      <input
                        type="range"
                        min={0}
                        max={200}
                        value={saturation}
                        onChange={(e) => setSaturation(Number(e.target.value))}
                        className="w-full accent-indigo-600"
                      />
                    </div>
                  </div>
                </div>
              )}

              {activeImageUrl && (
                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t border-slate-200 dark:border-[#242B3D]">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSaveToProjectLibrary()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Save to Project
                    </button>
                    <button
                      type="button"
                      disabled={generating || !prompt.trim()}
                      onClick={() => void handleGenerate()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232] disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Regenerate
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      value={exportFormat}
                      onChange={(e) => setExportFormat(e.target.value as 'png' | 'jpeg' | 'webp')}
                      aria-label="Export format"
                      className="px-2 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                    >
                      <option value="png">PNG</option>
                      <option value="jpeg">JPEG</option>
                      <option value="webp">WebP</option>
                    </select>
                    <button
                      type="button"
                      onClick={handleDownloadEdited}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </button>
                  </div>
                </div>
              )}
            </div>

            {gallery.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Recent Generations ({gallery.length})
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-3">
                  {gallery.map((item, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setActiveImageUrl(item.url);
                        setActiveAttribution(item.attribution || null);
                        if (item.promptUsed) setPrompt(item.promptUsed);
                        resetEdits();
                      }}
                      className={`rounded-lg border overflow-hidden text-left bg-white dark:bg-[#141925] transition-colors ${
                        activeImageUrl === item.url
                          ? 'border-indigo-600 ring-1 ring-indigo-600'
                          : 'border-slate-200 dark:border-[#242B3D] hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <img
                        src={item.url}
                        alt={item.meta}
                        referrerPolicy="no-referrer"
                        className="aspect-video w-full object-cover bg-slate-100 dark:bg-slate-800"
                      />
                      <div className="p-1.5 text-[10px] text-slate-500 truncate">{item.meta}</div>
                    </button>
                  ))}
                </div>
                {activeAttribution && (
                  <div className="pt-1">
                    <StockImageAttributionBadge
                      attribution={activeAttribution}
                      onRefreshSearch={() => setStudioTab('search')}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        )}
      </div>

      {pendingUploadFile && (
        <ImageCropAdjustModal
          file={pendingUploadFile}
          title="Crop, Resize & Adjust Uploaded Image"
          defaultAspect="original"
          onCancel={() => setPendingUploadFile(null)}
          onApply={handleApplyUploadedImage}
        />
      )}
    </StudioLayout>
  );
}
