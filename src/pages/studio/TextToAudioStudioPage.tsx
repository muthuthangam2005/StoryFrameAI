import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Film,
  Layers,
  Loader2,
  Pause,
  Play,
  Search,
  Volume2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { StudioLayout } from '../../components/StudioLayout';
import { VideoStepSwitcher } from '../../components/VideoStepSwitcher';
import { QuotaMeterBar } from '../../components/QuotaMeterBar';
import { useProjects } from '../../context/ProjectContext';
import { useToast } from '../../context/ToastContext';
import { useProviderData } from '../../hooks/useProviderData';
import { apiRequest } from '../../lib/apiClient';
import { downloadBlob, sanitizeFilename } from '../../lib/exporters';
import { saveMediaAsset } from '../../lib/mediaDb';
import {
  measureBlobAudioDuration,
  type NeuralLocaleGroup,
  type NeuralVoiceInfo,
  type TtsTonePreset,
} from '../../lib/videoPipeline';
import { TTS_SINGLE_MAX_CHARS, TTS_SPEAKER2_MAX_CHARS } from '../../../shared/studioLimits';
import type { ModelCapability, QuotaSnapshot } from '../../types/storyframe';

type EngineKey = 'free-neural' | string; // 'free-neural' or `${provider}::${modelId}`

function base64ToBlob(b64: string, mimeType: string): Blob {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: mimeType });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to encode audio asset.'));
    reader.readAsDataURL(blob);
  });
}

export function TextToAudioStudioPage() {
  const { activeProject, updateActiveProject } = useProjects();
  const { notify } = useToast();
  const { usageSnapshots, updateQuotaSnapshot } = useProviderData();

  // Models & Catalog
  const [registryTtsModels, setRegistryTtsModels] = useState<ModelCapability[]>([]);
  const [neuralLocales, setNeuralLocales] = useState<NeuralLocaleGroup[]>([]);
  const [neuralVoices, setNeuralVoices] = useState<NeuralVoiceInfo[]>([]);
  const [tonePresets, setTonePresets] = useState<TtsTonePreset[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);

  // Selection State
  const [engineKey, setEngineKey] = useState<EngineKey>('free-neural');
  const [languageSearch, setLanguageSearch] = useState('');
  const [selectedLanguage, setSelectedLanguage] = useState('en-US');
  const [selectedVoice, setSelectedVoice] = useState('en-US-AriaNeural');
  const [selectedToneId, setSelectedToneId] = useState('storyteller');
  const [styleDirection, setStyleDirection] = useState(
    'Warm, engaging storyteller with natural pauses and clear diction',
  );
  const [ratePct, setRatePct] = useState(0);
  const [pitchPct, setPitchPct] = useState(0);
  const [volumePct, setVolumePct] = useState(0);

  // Target & Script
  const [targetSlot, setTargetSlot] = useState<string>('full_story'); // 'full_story' or sceneId
  const [textInput, setTextInput] = useState('');
  const [multiSpeaker, setMultiSpeaker] = useState(false);
  const [speaker2Name, setSpeaker2Name] = useState('CoHost');
  const [speaker2Voice, setSpeaker2Voice] = useState('Puck');
  const [speaker2Text, setSpeaker2Text] = useState('');

  // Playback / Batch State
  const [generating, setGenerating] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioExt, setAudioExt] = useState<'mp3' | 'wav'>('mp3');
  const [audioDuration, setAudioDuration] = useState<number>(0);
  const [generatedMeta, setGeneratedMeta] = useState('');
  const [playing, setPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const audioElRef = useRef<HTMLAudioElement | null>(null);

  // Cleanup object URLs
  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  // Load Free Neural TTS catalog + Provider registry TTS models in parallel
  useEffect(() => {
    let active = true;
    setCatalogLoading(true);
    Promise.all([
      apiRequest<{
        locales: NeuralLocaleGroup[];
        voices: NeuralVoiceInfo[];
        tonePresets: TtsTonePreset[];
      }>('/api/ai/tts/catalog', { requireAuthToken: false }),
      apiRequest<{ models: ModelCapability[] }>('/api/providers/registry', { requireAuthToken: false }),
    ])
      .then(([cat, reg]) => {
        if (!active) return;
        setNeuralLocales(cat.locales || []);
        setNeuralVoices(cat.voices || []);
        setTonePresets(cat.tonePresets || []);
        if (cat.tonePresets?.[0]) {
          setSelectedToneId(cat.tonePresets[0].id);
          setStyleDirection(cat.tonePresets[0].stylePrompt);
        }
        setRegistryTtsModels((reg.models || []).filter((m) => m.task === 'tts'));
      })
      .catch(() => {
        if (active) notify('Could not load complete voice catalog. Using defaults.', 'info');
      })
      .finally(() => {
        if (active) setCatalogLoading(false);
      });
    return () => {
      active = false;
    };
  }, [notify]);

  const isFreeNeural = engineKey === 'free-neural';
  const currentRegistryModel = useMemo(() => {
    if (isFreeNeural) return undefined;
    const [prov, id] = engineKey.split('::');
    return registryTtsModels.find((m) => m.provider === prov && m.id === id);
  }, [engineKey, isFreeNeural, registryTtsModels]);

  // Filtered languages
  const filteredLocales = useMemo(() => {
    const q = languageSearch.trim().toLowerCase();
    if (isFreeNeural) {
      return neuralLocales.filter(
        (l) => !q || l.label.toLowerCase().includes(q) || l.code.toLowerCase().includes(q),
      );
    }
    const list = (currentRegistryModel?.supportedLanguages || []).map((l) => ({
      code: l.code,
      label: l.label,
      voiceCount: (currentRegistryModel?.supportedVoices || []).filter((v) => v.languages.includes(l.code)).length,
    }));
    return list.filter((l) => !q || l.label.toLowerCase().includes(q) || l.code.toLowerCase().includes(q));
  }, [isFreeNeural, neuralLocales, currentRegistryModel, languageSearch]);

  // Voices for selected language
  const availableVoices = useMemo(() => {
    if (isFreeNeural) {
      return neuralVoices
        .filter((v) => v.locale === selectedLanguage)
        .map((v) => ({
          id: v.id,
          label: v.label,
          subtitle: `${v.gender}${v.personalities.length ? ` · ${v.personalities.slice(0, 2).join(', ')}` : ''}`,
        }));
    }
    return (currentRegistryModel?.supportedVoices || [])
      .filter((v) => v.languages.includes(selectedLanguage))
      .map((v) => ({
        id: v.id,
        label: v.label,
        subtitle: `${v.gender} · ${v.tone}`,
      }));
  }, [isFreeNeural, neuralVoices, currentRegistryModel, selectedLanguage]);

  // Reset language when engine changes
  useEffect(() => {
    setLanguageSearch('');
    if (isFreeNeural) {
      if (neuralLocales.length && !neuralLocales.some((l) => l.code === selectedLanguage)) {
        const preferred = neuralLocales.find((l) => l.code === 'en-US') || neuralLocales[0];
        setSelectedLanguage(preferred.code);
      }
      setMultiSpeaker(false);
    } else if (currentRegistryModel) {
      if (!currentRegistryModel.supportedLanguages.some((l) => l.code === selectedLanguage)) {
        setSelectedLanguage(currentRegistryModel.supportedLanguages[0]?.code || 'en-US');
      }
      if (!currentRegistryModel.supportsMultiSpeaker) {
        setMultiSpeaker(false);
      }
    }
  }, [engineKey, isFreeNeural, neuralLocales, currentRegistryModel, selectedLanguage]);

  // Reset voice when language or engine changes
  useEffect(() => {
    if (!availableVoices.length) {
      setSelectedVoice('');
      return;
    }
    if (!availableVoices.some((v) => v.id === selectedVoice)) {
      setSelectedVoice(availableVoices[0].id);
    }
    if (!availableVoices.some((v) => v.id === speaker2Voice)) {
      setSpeaker2Voice(availableVoices[1]?.id || availableVoices[0].id);
    }
  }, [availableVoices, selectedVoice, speaker2Voice]);

  useEffect(() => {
    if (audioElRef.current) {
      audioElRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed]);

  const applyTonePreset = (preset: TtsTonePreset) => {
    setSelectedToneId(preset.id);
    setStyleDirection(preset.stylePrompt);
    // Leave manual sliders available as fine-tuning offsets on top of the selected tone
  };

  const handleImportStoryNarration = () => {
    if (!activeProject) {
      notify('Open a project first to import narration text.', 'info');
      return;
    }
    if (targetSlot !== 'full_story') {
      const sc = activeProject.scenes?.find((s) => s.id === targetSlot);
      if (sc) {
        const raw = sc.narration || sc.dialogue || sc.description || '';
        const clamped = raw.slice(0, TTS_SINGLE_MAX_CHARS);
        setTextInput(clamped);
        notify(
          raw.length > TTS_SINGLE_MAX_CHARS
            ? `Imported first ${TTS_SINGLE_MAX_CHARS.toLocaleString()} chars of Scene ${sc.sceneNumber} (max clip length).`
            : `Imported text from Scene ${sc.sceneNumber}.`,
          raw.length > TTS_SINGLE_MAX_CHARS ? 'info' : 'success',
        );
        return;
      }
    }
    const combinedScenes = (activeProject.scenes || [])
      .map((s) => s.narration || s.description)
      .filter(Boolean)
      .join(' ');
    const text = combinedScenes || activeProject.storyBody || activeProject.summary || '';
    if (!text.trim()) {
      notify('This project has no narration text yet.', 'info');
      return;
    }
    const clamped = text.slice(0, TTS_SINGLE_MAX_CHARS);
    setTextInput(clamped);
    notify(
      text.length > TTS_SINGLE_MAX_CHARS
        ? `Imported first ${TTS_SINGLE_MAX_CHARS.toLocaleString()} chars of narration (split longer scripts across clips).`
        : 'Imported full project narration script.',
      text.length > TTS_SINGLE_MAX_CHARS ? 'info' : 'success',
    );
  };

  const requestTtsClip = async (text: string) => {
    const provider = isFreeNeural ? 'free-neural' : currentRegistryModel!.provider;
    const model = isFreeNeural ? 'edge-neural-tts' : currentRegistryModel!.id;

    const res = await apiRequest<{
      audioBase64: string;
      mimeType: string;
      provider: string;
      model: string;
      quota?: QuotaSnapshot;
    }>('/api/ai/tts', {
      method: 'POST',
      body: {
        provider,
        model,
        language: selectedLanguage,
        voice: selectedVoice,
        tonePreset: selectedToneId || undefined,
        styleDirection,
        ratePct,
        pitchPct,
        volumePct,
        text,
        multiSpeaker: Boolean(!isFreeNeural && multiSpeaker && currentRegistryModel?.supportsMultiSpeaker),
        speaker2Name,
        speaker2Voice,
        speaker2Text,
      },
    });

    if (res.quota) {
      updateQuotaSnapshot(res.quota);
    }

    const mime = res.mimeType || (isFreeNeural ? 'audio/mpeg' : 'audio/wav');
    const ext: 'mp3' | 'wav' = mime.includes('mpeg') || mime.includes('mp3') ? 'mp3' : 'wav';
    const blob = base64ToBlob(res.audioBase64, mime);
    const durationSec = await measureBlobAudioDuration(blob);
    return { blob, mime, ext, durationSec, meta: res };
  };

  const handleGenerateSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLanguage || !selectedVoice || !textInput.trim()) {
      notify('Select a language, voice, and enter narration text first.', 'info');
      return;
    }
    setGenerating(true);
    try {
      const { blob, mime, ext, durationSec, meta } = await requestTtsClip(textInput);
      const url = URL.createObjectURL(blob);
      setAudioUrl((prevUrl) => {
        if (prevUrl) URL.revokeObjectURL(prevUrl);
        return url;
      });
      setAudioBlob(blob);
      setAudioExt(ext);
      setAudioDuration(durationSec);
      setPlaying(false);
      setGeneratedMeta(
        `${isFreeNeural ? 'Free Neural TTS' : meta.provider} / ${selectedLanguage} / ${selectedVoice}`,
      );

      if (activeProject) {
        const dataUrl = await blobToDataUrl(blob);
        const assetId = `tts_${activeProject.id}_${Date.now()}`;
        const labelName =
          targetSlot === 'full_story'
            ? `${activeProject.title}-full-narration.${ext}`
            : `${activeProject.title}-scene.${ext}`;
        await saveMediaAsset({
          id: assetId,
          projectId: activeProject.id,
          kind: 'audio',
          mimeType: mime,
          name: labelName,
          dataUrl,
          createdAt: new Date().toISOString(),
        });

        if (targetSlot === 'full_story') {
          updateActiveProject(
            (prev) => ({
              ...prev,
              videoSettings: {
                aspectRatio: prev.videoSettings?.aspectRatio || '16:9',
                transition: prev.videoSettings?.transition || 'fade',
                showCaptions: prev.videoSettings?.showCaptions ?? true,
                showTextOverlay: prev.videoSettings?.showTextOverlay ?? true,
                bgMusicVolume: prev.videoSettings?.bgMusicVolume ?? 0.25,
                ...prev.videoSettings,
                fullStoryAudioAssetId: assetId,
                fullStoryAudioName: labelName,
              },
            }),
            true,
          );
          notify('Full-story narration generated & attached to Video Studio.', 'success');
        } else {
          updateActiveProject(
            (prev) => ({
              ...prev,
              scenes: (prev.scenes || []).map((sc) =>
                sc.id === targetSlot
                  ? {
                      ...sc,
                      audioAssetId: assetId,
                      audioDurationSec: durationSec || sc.audioDurationSec,
                      durationSec: durationSec > 0 ? Math.max(sc.durationSec || 6, Math.ceil(durationSec)) : sc.durationSec,
                    }
                  : sc,
              ),
            }),
            true,
          );
          notify('Scene narration generated & attached to the selected scene.', 'success');
        }
      } else {
        notify('Audio synthesized and ready to download.', 'success');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Speech synthesis failed.', 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleGenerateAllScenes = async () => {
    const scenes = activeProject?.scenes || [];
    if (!activeProject || scenes.length === 0) {
      notify('Open a project with storyboard scenes first.', 'info');
      return;
    }
    if (!selectedLanguage || !selectedVoice) {
      notify('Pick a language and voice first.', 'info');
      return;
    }
    const eligible = scenes.filter((s) => (s.narration || s.dialogue || s.description || '').trim().length > 0);
    if (!eligible.length) {
      notify('No scenes contain narration, dialogue, or description text.', 'info');
      return;
    }

    setBatchRunning(true);
    setBatchProgress({ done: 0, total: eligible.length, label: 'Starting scene narration batch...' });

    const sceneAudioMap = new Map<string, { assetId: string; durationSec: number }>();
    let successCount = 0;

    try {
      for (let i = 0; i < eligible.length; i++) {
        const sc = eligible[i];
        const script = (sc.narration || sc.dialogue || sc.description || '').trim();
        setBatchProgress({
          done: i,
          total: eligible.length,
          label: `Generating Scene ${sc.sceneNumber}: ${sc.title}...`,
        });

        const { blob, mime, ext, durationSec } = await requestTtsClip(script);
        const dataUrl = await blobToDataUrl(blob);
        const assetId = `tts_${activeProject.id}_sc${sc.sceneNumber}_${Date.now()}`;
        await saveMediaAsset({
          id: assetId,
          projectId: activeProject.id,
          kind: 'audio',
          mimeType: mime,
          name: `Scene ${String(sc.sceneNumber).padStart(2, '0')} - ${sc.title}.${ext}`,
          dataUrl,
          createdAt: new Date().toISOString(),
        });
        sceneAudioMap.set(sc.id, { assetId, durationSec });
        successCount += 1;

        // Preview the latest scene audio inline
        if (i === 0) {
          const previewUrl = URL.createObjectURL(blob);
          setAudioUrl((prevUrl) => {
            if (prevUrl) URL.revokeObjectURL(prevUrl);
            return previewUrl;
          });
          setAudioBlob(blob);
          setAudioExt(ext);
          setAudioDuration(durationSec);
          setGeneratedMeta(`Scene ${sc.sceneNumber} preview / ${selectedLanguage} / ${selectedVoice}`);
        }
      }

      updateActiveProject(
        (prev) => ({
          ...prev,
          scenes: (prev.scenes || []).map((sc) => {
            const match = sceneAudioMap.get(sc.id);
            if (!match) return sc;
            return {
              ...sc,
              audioAssetId: match.assetId,
              audioDurationSec: match.durationSec,
              durationSec:
                match.durationSec > 0
                  ? Math.max(sc.durationSec || 6, Math.ceil(match.durationSec))
                  : sc.durationSec,
            };
          }),
        }),
        true,
      );

      setBatchProgress({
        done: eligible.length,
        total: eligible.length,
        label: `Done! ${successCount} scenes synced to Video Studio.`,
      });
      notify(`Generated and linked narration for ${successCount} scenes.`, 'success');
    } catch (err) {
      notify(
        `Generated ${successCount} of ${eligible.length} scenes before error: ${
          err instanceof Error ? err.message : 'TTS failed'
        }`,
        'error',
      );
      if (successCount > 0) {
        updateActiveProject(
          (prev) => ({
            ...prev,
            scenes: (prev.scenes || []).map((sc) => {
              const match = sceneAudioMap.get(sc.id);
              if (!match) return sc;
              return {
                ...sc,
                audioAssetId: match.assetId,
                audioDurationSec: match.durationSec,
              };
            }),
          }),
          true,
        );
      }
    } finally {
      setBatchRunning(false);
    }
  };

  const togglePlay = () => {
    if (!audioElRef.current) return;
    if (audioElRef.current.paused) {
      audioElRef.current
        .play()
        .then(() => setPlaying(true))
        .catch(() => {
          setPlaying(false);
          notify('Playback was blocked by the browser. Use the audio player controls directly.', 'info');
        });
    } else {
      audioElRef.current.pause();
      setPlaying(false);
    }
  };

  const projectScenes = activeProject?.scenes || [];
  const activeTone = tonePresets.find((t) => t.id === selectedToneId);

  return (
    <StudioLayout title="Video — Audio & Narration" domain="video">
      <div className="max-w-5xl space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-2">
            <div>
              <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Audio & Narration</h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                Generate free narration across {neuralLocales.length || 140}+ languages and {neuralVoices.length || 300}+ neural voices synced to your Video project.
              </p>
            </div>
            <VideoStepSwitcher group="audio" />
          </div>
          {activeProject && (
            <Link
              to="/app/video"
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:border-indigo-500/60 whitespace-nowrap shrink-0"
            >
              <Film className="w-4 h-4 text-indigo-500" />
              <span>Preview & Export</span>
            </Link>
          )}
        </div>

        <form
          onSubmit={handleGenerateSingle}
          className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-6"
        >
          {/* Step 1: Engine, Searchable Language, Voice */}
          <div className="grid md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                1. Voice Engine (Free)
              </label>
              <select
                value={engineKey}
                onChange={(e) => setEngineKey(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
              >
                <option value="free-neural">
                  Free Neural TTS ({neuralLocales.length || 140}+ Languages · No Key)
                </option>
                {registryTtsModels.map((m) => (
                  <option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
                    {m.label} ({m.provider === 'gemini' ? 'Free Default' : 'BYOK'})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                2. Language ({filteredLocales.length} shown)
              </label>
              <div className="relative mb-1.5">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={languageSearch}
                  onChange={(e) => setLanguageSearch(e.target.value)}
                  placeholder="Search Tamil, Hindi, Spanish, Japanese..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                />
              </div>
              <select
                value={selectedLanguage}
                onChange={(e) => setSelectedLanguage(e.target.value)}
                disabled={catalogLoading && !filteredLocales.length}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
              >
                {filteredLocales.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label} ({l.voiceCount})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                3. Voice ({availableVoices.length} available)
              </label>
              <select
                value={selectedVoice}
                onChange={(e) => setSelectedVoice(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
              >
                {availableVoices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label} ({v.subtitle})
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                {isFreeNeural
                  ? 'Free MP3 output · Works with zero API key or credit card.'
                  : `${currentRegistryModel?.supportedOutputFormats?.join(', ') || 'WAV'} output · ${currentRegistryModel?.billingNote || ''}`}
              </p>
            </div>
          </div>

          {!isFreeNeural && currentRegistryModel && (
            <QuotaMeterBar
              compact
              snapshot={usageSnapshots.find((s) => s.provider === currentRegistryModel.provider)}
            />
          )}

          {/* Step 2: Free Tone Presets */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                4. Tone & Delivery Presets ({tonePresets.length} free styles)
              </label>
              {activeTone && (
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {activeTone.description}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {tonePresets.map((preset) => {
                const active = selectedToneId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applyTonePreset(preset)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : 'border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-700 dark:text-slate-300 hover:border-indigo-500/50'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Step 3: Custom Direction + Speed / Pitch / Volume Sliders */}
          <div className="grid lg:grid-cols-12 gap-4 items-end">
            <div className="lg:col-span-5">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Custom Tone / Direction Prompt
              </label>
              <input
                value={styleDirection}
                onChange={(e) => {
                  setStyleDirection(e.target.value);
                  if (selectedToneId) setSelectedToneId('');
                }}
                placeholder="e.g., Warm documentary narrator, dramatic slow mystery..."
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
              />
            </div>
            <div className="lg:col-span-2">
              <label className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 mb-1 tabular-nums">
                <span>Speed</span>
                <span>{ratePct >= 0 ? `+${ratePct}%` : `${ratePct}%`}</span>
              </label>
              <input
                type="range"
                min={-40}
                max={60}
                step={2}
                value={ratePct}
                onChange={(e) => setRatePct(Number(e.target.value))}
                className="w-full accent-indigo-600"
              />
            </div>
            <div className="lg:col-span-2">
              <label className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 mb-1 tabular-nums">
                <span>Pitch</span>
                <span>{pitchPct >= 0 ? `+${pitchPct}%` : `${pitchPct}%`}</span>
              </label>
              <input
                type="range"
                min={-30}
                max={30}
                step={2}
                value={pitchPct}
                onChange={(e) => setPitchPct(Number(e.target.value))}
                className="w-full accent-cyan-500"
              />
            </div>
            <div className="lg:col-span-3">
              <label className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 mb-1 tabular-nums">
                <span>Volume</span>
                <span>{volumePct >= 0 ? `+${volumePct}%` : `${volumePct}%`}</span>
              </label>
              <input
                type="range"
                min={-30}
                max={30}
                step={2}
                value={volumePct}
                onChange={(e) => setVolumePct(Number(e.target.value))}
                className="w-full accent-indigo-500"
              />
            </div>
          </div>

          {!isFreeNeural && currentRegistryModel?.supportsMultiSpeaker && (
            <label className="inline-flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={multiSpeaker}
                onChange={(e) => setMultiSpeaker(e.target.checked)}
                className="rounded border-slate-300 accent-indigo-600"
              />
              Enable Dual-Speaker Screenplay Mode
            </label>
          )}

          {/* Target Attachment Slot */}
          {activeProject && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-[#242B3D]">
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Save audio to:
                </label>
                <select
                  value={targetSlot}
                  onChange={(e) => setTargetSlot(e.target.value)}
                  className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                >
                  <option value="full_story">Full-Story Master Narration Track</option>
                  {projectScenes.map((s) => (
                    <option key={s.id} value={s.id}>
                      Scene {s.sceneNumber}: {s.title}
                      {s.audioAssetId ? ' (Has Audio)' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={handleImportStoryNarration}
                className="text-xs font-semibold text-blue-600 dark:text-cyan-400 hover:underline whitespace-nowrap shrink-0"
              >
                Import text from "{activeProject.title}"
              </button>
            </div>
          )}

          {/* Script Textarea */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {multiSpeaker ? 'Speaker 1 (Narrator) Script' : 'Narration Script'}
              </label>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {textInput.length.toLocaleString()} / {TTS_SINGLE_MAX_CHARS.toLocaleString()} chars
              </span>
            </div>
            <textarea
              required
              rows={5}
              maxLength={TTS_SINGLE_MAX_CHARS}
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder="Write or paste narration in any supported language (long scripts are automatically split and merged seamlessly)..."
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
            />
          </div>

          {!isFreeNeural && multiSpeaker && currentRegistryModel?.supportsMultiSpeaker && (
            <div className="p-4 rounded-xl border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] space-y-3">
              <div className="grid sm:grid-cols-2 gap-3">
                <input
                  value={speaker2Name}
                  onChange={(e) => setSpeaker2Name(e.target.value)}
                  placeholder="Second speaker name"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
                />
                <select
                  value={speaker2Voice}
                  onChange={(e) => setSpeaker2Voice(e.target.value)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
                >
                  {availableVoices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label} ({v.subtitle})
                    </option>
                  ))}
                </select>
              </div>
              <textarea
                rows={3}
                maxLength={TTS_SPEAKER2_MAX_CHARS}
                value={speaker2Text}
                onChange={(e) => setSpeaker2Text(e.target.value)}
                placeholder={`Second speaker dialogue line (max ${TTS_SPEAKER2_MAX_CHARS.toLocaleString()} chars)...`}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925]"
              />
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={generating || batchRunning || !selectedVoice}
              className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Volume2 className="w-4 h-4" />}
              <span>
                {generating
                  ? 'Synthesizing...'
                  : targetSlot === 'full_story'
                    ? `Generate ${isFreeNeural ? 'MP3' : 'Audio'} Narration`
                    : 'Generate Selected Scene Audio'}
              </span>
            </button>

            {activeProject && projectScenes.length > 0 && (
              <button
                type="button"
                disabled={generating || batchRunning || !selectedVoice}
                onClick={() => void handleGenerateAllScenes()}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg border border-cyan-500/50 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {batchRunning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Layers className="w-4 h-4" />}
                <span>
                  {batchRunning
                    ? 'Generating All Scenes...'
                    : `Generate Narration for All ${projectScenes.length} Scenes`}
                </span>
              </button>
            )}
          </div>

          {batchProgress && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-xs tabular-nums text-slate-600 dark:text-slate-300">
                <span className="inline-flex items-center gap-1.5">
                  {batchProgress.done === batchProgress.total ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-500" />
                  )}
                  {batchProgress.label}
                </span>
                <span>
                  {batchProgress.done} / {batchProgress.total}
                </span>
              </div>
              <div className="h-2 rounded-full bg-slate-200 dark:bg-[#0B0F19] overflow-hidden">
                <div
                  className="h-full bg-cyan-500 transition-all"
                  style={{ width: `${Math.round((batchProgress.done / Math.max(1, batchProgress.total)) * 100)}%` }}
                />
              </div>
            </div>
          )}
        </form>

        {/* Audio Preview & Download */}
        {audioUrl && (
          <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">Generated Audio</h2>
                <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {generatedMeta}
                  {audioDuration ? ` · ${audioDuration.toFixed(1)}s` : ''}
                  {` · ${audioExt.toUpperCase()}`}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {audioBlob && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadBlob(audioBlob, sanitizeFilename(activeProject?.title || 'storyframe-audio', audioExt))
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-500"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download {audioExt.toUpperCase()}
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={togglePlay}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500"
              >
                {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {playing ? 'Pause' : 'Play'}
              </button>
              <audio
                ref={audioElRef}
                src={audioUrl}
                controls
                onLoadedMetadata={(e) => {
                  const dur = e.currentTarget.duration;
                  if (Number.isFinite(dur) && dur > 0) setAudioDuration(dur);
                }}
                onEnded={() => setPlaying(false)}
                className="flex-1 min-w-[220px]"
              />
              <div className="flex items-center gap-2 text-xs">
                <span>Preview Speed:</span>
                <select
                  value={playbackSpeed}
                  onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
                  className="px-2 py-1 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] tabular-nums"
                >
                  <option value={0.8}>0.8x</option>
                  <option value={1}>1.0x</option>
                  <option value={1.15}>1.15x</option>
                  <option value={1.3}>1.3x</option>
                </select>
              </div>
            </div>
          </div>
        )}
      </div>
    </StudioLayout>
  );
}
