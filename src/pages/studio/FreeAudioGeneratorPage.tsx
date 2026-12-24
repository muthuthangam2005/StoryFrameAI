import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  Download,
  FileText,
  Film,
  Headphones,
  Loader2,
  Pause,
  Pencil,
  Play,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { StudioLayout } from '../../components/StudioLayout';
import { VideoStepSwitcher } from '../../components/VideoStepSwitcher';
import { useToast } from '../../context/ToastContext';
import { apiRequest } from '../../lib/apiClient';
import { extractDocumentContent } from '../../lib/documentExtractor';
import { downloadBlob, sanitizeFilename } from '../../lib/exporters';
import {
  FREE_AUDIO_LIBRARY_PROJECT_ID,
  deleteMediaAsset,
  listFreeAudioLibrary,
  renameMediaAsset,
  saveMediaAsset,
  type StoredMediaAsset,
} from '../../lib/mediaDb';
import {
  measureBlobAudioDuration,
  type NeuralLocaleGroup,
  type NeuralVoiceInfo,
  type TtsTonePreset,
} from '../../lib/videoPipeline';
import { TTS_SINGLE_MAX_CHARS } from '../../../shared/studioLimits';

const MAX_TEXT_CHARS = TTS_SINGLE_MAX_CHARS;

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

function formatSourceLabel(kind: 'txt' | 'pdf' | 'docx' | 'image-ocr'): string {
  if (kind === 'pdf') return 'PDF';
  if (kind === 'docx') return 'DOCX';
  if (kind === 'image-ocr') return 'Image OCR';
  return 'Text';
}

export function FreeAudioGeneratorPage() {
  const { confirm, notify } = useToast();

  // Catalog state
  const [neuralLocales, setNeuralLocales] = useState<NeuralLocaleGroup[]>([]);
  const [neuralVoices, setNeuralVoices] = useState<NeuralVoiceInfo[]>([]);
  const [tonePresets, setTonePresets] = useState<TtsTonePreset[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);

  // Voice & tone selection
  const [languageSearch, setLanguageSearch] = useState('');
  const [selectedLanguage, setSelectedLanguage] = useState('en-US');
  const [selectedVoice, setSelectedVoice] = useState('en-US-AriaNeural');
  const [selectedToneId, setSelectedToneId] = useState('');
  const [styleDirection, setStyleDirection] = useState('');
  const [ratePct, setRatePct] = useState(0);
  const [pitchPct, setPitchPct] = useState(0);
  const [volumePct, setVolumePct] = useState(0);

  // Source text & document upload state
  const [clipTitle, setClipTitle] = useState('');
  const [textInput, setTextInput] = useState('');
  const [extractingDoc, setExtractingDoc] = useState(false);
  const [uploadedDocMeta, setUploadedDocMeta] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Synthesis & preview state
  const [generating, setGenerating] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioDuration, setAudioDuration] = useState(0);
  const [generatedMeta, setGeneratedMeta] = useState('');
  const [savedToLibraryId, setSavedToLibraryId] = useState<string | null>(null);
  const [savingToLibrary, setSavingToLibrary] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const audioElRef = useRef<HTMLAudioElement | null>(null);

  // Shared Free Audio Library state
  const [libraryItems, setLibraryItems] = useState<StoredMediaAsset[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(true);
  const [playingLibId, setPlayingLibId] = useState<string | null>(null);
  const [editingLibId, setEditingLibId] = useState<string | null>(null);
  const [editingLibName, setEditingLibName] = useState('');
  const libAudioRef = useRef<HTMLAudioElement | null>(null);

  const refreshLibrary = async () => {
    setLibraryLoading(true);
    try {
      const items = await listFreeAudioLibrary();
      setLibraryItems(items);
    } finally {
      setLibraryLoading(false);
    }
  };

  useEffect(() => {
    void refreshLibrary();
    return () => {
      libAudioRef.current?.pause();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  useEffect(() => {
    let active = true;
    setCatalogLoading(true);
    apiRequest<{
      locales: NeuralLocaleGroup[];
      voices: NeuralVoiceInfo[];
      tonePresets: TtsTonePreset[];
    }>('/api/ai/tts/catalog', { requireAuthToken: false })
      .then((cat) => {
        if (!active) return;
        setNeuralLocales(cat.locales || []);
        setNeuralVoices(cat.voices || []);
        setTonePresets(cat.tonePresets || []);
        if (cat.tonePresets?.[0]) {
          setSelectedToneId(cat.tonePresets[0].id);
          setStyleDirection(cat.tonePresets[0].stylePrompt);
        }
      })
      .catch(() => {
        if (active) notify('Could not load voice catalog. Please retry shortly.', 'info');
      })
      .finally(() => {
        if (active) setCatalogLoading(false);
      });
    return () => {
      active = false;
    };
  }, [notify]);

  const filteredLocales = useMemo(() => {
    const q = languageSearch.trim().toLowerCase();
    return neuralLocales.filter(
      (l) => !q || l.label.toLowerCase().includes(q) || l.code.toLowerCase().includes(q),
    );
  }, [neuralLocales, languageSearch]);

  const availableVoices = useMemo(
    () => neuralVoices.filter((v) => v.locale === selectedLanguage),
    [neuralVoices, selectedLanguage],
  );

  useEffect(() => {
    if (!availableVoices.length) {
      setSelectedVoice('');
      return;
    }
    if (!availableVoices.some((v) => v.id === selectedVoice)) {
      setSelectedVoice(availableVoices[0].id);
    }
  }, [availableVoices, selectedVoice]);

  useEffect(() => {
    if (audioElRef.current) {
      audioElRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed]);

  const handleDocumentUpload = async (file: File) => {
    setExtractingDoc(true);
    try {
      const result = await extractDocumentContent(file);
      const trimmed = result.text.slice(0, MAX_TEXT_CHARS);
      setTextInput(trimmed);
      const wasTruncated = result.text.length > MAX_TEXT_CHARS;
      const parts = [
        file.name,
        formatSourceLabel(result.sourceKind),
        result.pageCount ? `${result.pageCount} pages` : '',
        `${trimmed.length.toLocaleString()} chars`,
        wasTruncated ? `(trimmed from ${result.text.length.toLocaleString()})` : '',
      ].filter(Boolean);
      setUploadedDocMeta(parts.join(' · '));
      if (!clipTitle.trim()) {
        const stem = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
        setClipTitle(stem.slice(0, 60));
      }
      notify(
        wasTruncated
          ? `Extracted text from ${file.name} (trimmed to ${MAX_TEXT_CHARS.toLocaleString()} characters).`
          : `Extracted text from ${file.name}.`,
        'success',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not extract text from file.', 'error');
    } finally {
      setExtractingDoc(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLanguage || !selectedVoice || !textInput.trim()) {
      notify('Choose a language, voice, and paste or upload text first.', 'info');
      return;
    }
    setGenerating(true);
    setSavedToLibraryId(null);
    try {
      const res = await apiRequest<{
        audioBase64: string;
        mimeType: string;
        provider: string;
        model: string;
      }>('/api/ai/tts', {
        method: 'POST',
        body: {
          provider: 'free-neural',
          model: 'edge-neural-tts',
          language: selectedLanguage,
          voice: selectedVoice,
          tonePreset: selectedToneId || undefined,
          styleDirection,
          ratePct,
          pitchPct,
          volumePct,
          text: textInput.trim(),
        },
      });

      const mime = res.mimeType || 'audio/mpeg';
      const blob = base64ToBlob(res.audioBase64, mime);
      const durationSec = await measureBlobAudioDuration(blob).catch(() => 0);
      const url = URL.createObjectURL(blob);
      setAudioUrl((prevUrl) => {
        if (prevUrl) URL.revokeObjectURL(prevUrl);
        return url;
      });
      setAudioBlob(blob);
      setAudioDuration(durationSec);
      setPlaying(false);
      setGeneratedMeta(`${selectedLanguage} · ${selectedVoice}${durationSec ? ` · ${durationSec.toFixed(1)}s` : ''}`);
      notify('Free MP3 audio generated. Preview, download, or save it to your Library.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Audio generation failed.', 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveToLibrary = async () => {
    if (!audioBlob) return;
    setSavingToLibrary(true);
    try {
      const dataUrl = await blobToDataUrl(audioBlob);
      const rawTitle =
        clipTitle.trim() ||
        textInput.trim().split(/\s+/).slice(0, 5).join(' ') ||
        `Free Audio ${new Date().toLocaleDateString()}`;
      const cleanName = sanitizeFilename(rawTitle, 'mp3');
      const assetId = `free_lib_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      await saveMediaAsset({
        id: assetId,
        projectId: FREE_AUDIO_LIBRARY_PROJECT_ID,
        kind: 'audio',
        mimeType: audioBlob.type || 'audio/mpeg',
        name: cleanName,
        dataUrl,
        createdAt: new Date().toISOString(),
      });
      setSavedToLibraryId(assetId);
      await refreshLibrary();
      notify(`Saved "${cleanName}" to your Free Audio Library.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save audio clip.', 'error');
    } finally {
      setSavingToLibrary(false);
    }
  };

  const toggleMainPreview = () => {
    if (!audioElRef.current) return;
    if (audioElRef.current.paused) {
      libAudioRef.current?.pause();
      setPlayingLibId(null);
      audioElRef.current
        .play()
        .then(() => setPlaying(true))
        .catch(() => {
          setPlaying(false);
          notify('Use the audio player controls directly to play.', 'info');
        });
    } else {
      audioElRef.current.pause();
      setPlaying(false);
    }
  };

  const toggleLibraryPlay = (asset: StoredMediaAsset) => {
    if (playingLibId === asset.id) {
      libAudioRef.current?.pause();
      setPlayingLibId(null);
      return;
    }
    audioElRef.current?.pause();
    setPlaying(false);
    libAudioRef.current?.pause();
    const audio = new Audio(asset.dataUrl);
    audio.onended = () => setPlayingLibId(null);
    audio.onerror = () => {
      setPlayingLibId(null);
      notify('Could not play this audio clip.', 'error');
    };
    libAudioRef.current = audio;
    setPlayingLibId(asset.id);
    audio.play().catch(() => {
      setPlayingLibId(null);
      notify('Playback was blocked by the browser.', 'info');
    });
  };

  const handleDownloadLibraryItem = async (asset: StoredMediaAsset) => {
    try {
      const resp = await fetch(asset.dataUrl);
      const blob = await resp.blob();
      const filename = asset.name.toLowerCase().endsWith('.mp3') || asset.name.toLowerCase().endsWith('.wav')
        ? asset.name
        : sanitizeFilename(asset.name, 'mp3');
      downloadBlob(blob, filename);
    } catch {
      notify('Failed to download clip.', 'error');
    }
  };

  const handleRenameCommit = async (assetId: string) => {
    const trimmed = editingLibName.trim();
    if (!trimmed) {
      setEditingLibId(null);
      return;
    }
    await renameMediaAsset(assetId, trimmed);
    setEditingLibId(null);
    await refreshLibrary();
    notify('Clip renamed.', 'success');
  };

  const handleDeleteLibraryItem = async (asset: StoredMediaAsset) => {
    const ok = await confirm({
      title: 'Delete audio clip?',
      message: `"${asset.name}" will be removed from your Free Audio Library. Any copies already imported into Video Studio projects remain safe.`,
      confirmLabel: 'Delete Clip',
      destructive: true,
    });
    if (!ok) return;
    if (playingLibId === asset.id) {
      libAudioRef.current?.pause();
      setPlayingLibId(null);
    }
    await deleteMediaAsset(asset.id);
    await refreshLibrary();
    notify('Clip removed from Free Audio Library.', 'info');
  };

  const activeTone = tonePresets.find((t) => t.id === selectedToneId);

  return (
    <StudioLayout title="Video — Text / Doc to Audio" domain="video">
      <div className="max-w-5xl space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-2">
            <div>
              <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2.5">
                <Headphones className="w-6 h-6 text-indigo-500 shrink-0" />
                <span>Text / Doc to Audio</span>
              </h1>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                Upload PDF, DOCX, TXT, or images (OCR), or paste text to generate free MP3 narration clips across {neuralLocales.length || 140}+ languages.
              </p>
            </div>
            <VideoStepSwitcher group="audio" />
          </div>
          <Link
            to="/app/video"
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:border-indigo-500/60 whitespace-nowrap shrink-0"
          >
            <Film className="w-4 h-4 text-indigo-500" />
            <span>Preview & Export</span>
          </Link>
        </div>

        {/* Main Standalone Generator Card */}
        <form
          onSubmit={handleGenerate}
          className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-6"
        >
          {/* Upload Document or Enter Title */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-[#242B3D]">
            <div className="flex-1 min-w-0">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Clip Name (optional)
              </label>
              <input
                value={clipTitle}
                onChange={(e) => setClipTitle(e.target.value)}
                placeholder="e.g., Chapter 1 Narration, Tamil Intro, Podcast Hook"
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.txt,.md,image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleDocumentUpload(f);
                }}
                className="hidden"
              />
              <button
                type="button"
                disabled={extractingDoc}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-cyan-500/50 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50 whitespace-nowrap"
              >
                {extractingDoc ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                <span>{extractingDoc ? 'Extracting text...' : 'Upload PDF / DOCX / TXT / Image'}</span>
              </button>
            </div>
          </div>

          {uploadedDocMeta && (
            <div className="flex items-center justify-between gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-xs text-slate-600 dark:text-slate-300">
              <span className="inline-flex items-center gap-2 min-w-0 truncate">
                <FileText className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
                <span className="truncate">{uploadedDocMeta}</span>
              </span>
              <button
                type="button"
                onClick={() => setUploadedDocMeta('')}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Clear upload notice"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Language & Voice */}
          <div className="grid md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Language ({filteredLocales.length} of {neuralLocales.length || 0})
              </label>
              <div className="relative mb-1.5">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={languageSearch}
                  onChange={(e) => setLanguageSearch(e.target.value)}
                  placeholder="Search English, Tamil, Hindi, Spanish, Arabic..."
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
                Neural Voice ({availableVoices.length} available)
              </label>
              <select
                value={selectedVoice}
                onChange={(e) => setSelectedVoice(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white md:mt-[34px]"
              >
                {availableVoices.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label} ({v.gender}
                    {v.personalities.length ? ` · ${v.personalities.slice(0, 2).join(', ')}` : ''})
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                100% free neural MP3 output · No API key required
              </p>
            </div>
          </div>

          {/* Tone Presets */}
          {tonePresets.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  Tone & Style Presets ({tonePresets.length})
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
                      onClick={() => {
                        setSelectedToneId(preset.id);
                        setStyleDirection(preset.stylePrompt);
                      }}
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
          )}

          {/* Custom Direction & Prosody Sliders */}
          <div className="grid lg:grid-cols-12 gap-4 items-end">
            <div className="lg:col-span-5">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Custom Direction (optional)
              </label>
              <input
                value={styleDirection}
                onChange={(e) => {
                  setStyleDirection(e.target.value);
                  if (selectedToneId) setSelectedToneId('');
                }}
                placeholder="Calm educational tone, expressive storytelling..."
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

          {/* Script Text */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Text to Speak
              </label>
              <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                <span>
                  {textInput.length.toLocaleString()} / {MAX_TEXT_CHARS.toLocaleString()} chars
                </span>
                {textInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setTextInput('');
                      setUploadedDocMeta('');
                    }}
                    className="text-rose-500 hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
            <textarea
              required
              rows={6}
              maxLength={MAX_TEXT_CHARS}
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder="Paste text here or upload a PDF, DOCX, TXT, or image above..."
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={generating || extractingDoc || !selectedVoice}
              className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 whitespace-nowrap"
            >
              {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Headphones className="w-4 h-4" />}
              <span>{generating ? 'Generating MP3...' : 'Generate Free MP3 Audio'}</span>
            </button>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Max 10 MB documents (PDF/DOCX/TXT) · Max 8 MB OCR images (PNG/JPEG/WebP)
            </span>
          </div>
        </form>

        {/* Generated Preview Card */}
        {audioUrl && (
          <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {clipTitle.trim() || 'Generated Audio Preview'}
                </h2>
                <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {generatedMeta} · MP3
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={savingToLibrary || Boolean(savedToLibraryId)}
                  onClick={() => void handleSaveToLibrary()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg border border-indigo-500/60 bg-indigo-600/10 text-indigo-700 dark:text-violet-300 hover:bg-indigo-600/20 disabled:opacity-60 whitespace-nowrap"
                >
                  {savingToLibrary ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : savedToLibraryId ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <BookmarkPlus className="w-3.5 h-3.5" />
                  )}
                  <span>{savedToLibraryId ? 'Saved to Library' : 'Save to Free Audio Library'}</span>
                </button>
                {audioBlob && (
                  <button
                    type="button"
                    onClick={() => downloadBlob(audioBlob, sanitizeFilename(clipTitle.trim() || 'free-audio', 'mp3'))}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-500 whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download MP3</span>
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={toggleMainPreview}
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
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => setPlaying(false)}
                className="flex-1 min-w-[220px]"
              />
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                <span>Speed:</span>
                <select
                  value={playbackSpeed}
                  onChange={(e) => setPlaybackSpeed(Number(e.target.value))}
                  className="px-2 py-1 rounded border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19]"
                >
                  <option value={0.8}>0.8x</option>
                  <option value={1}>1.0x</option>
                  <option value={1.15}>1.15x</option>
                  <option value={1.3}>1.3x</option>
                </select>
              </label>
            </div>
            {audioDuration > 0 && (
              <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                Duration: {audioDuration.toFixed(1)}s · Save to the Free Audio Library to import directly into any Video Studio project.
              </p>
            )}
          </div>
        )}

        {/* Shared Free Audio Library */}
        <section className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Shared Free Audio Library ({libraryItems.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Clips saved here stay independent of any story project and appear automatically inside Video Studio for one-click import.
              </p>
            </div>
          </div>

          {libraryLoading ? (
            <div className="py-6 text-xs text-slate-500 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading saved audio clips...
            </div>
          ) : libraryItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-[#242B3D] p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No saved clips yet. Generate an audio clip above and click “Save to Free Audio Library”.
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-[#242B3D] border border-slate-200 dark:border-[#242B3D] rounded-xl overflow-hidden">
              {libraryItems.map((item) => {
                const isPlaying = playingLibId === item.id;
                const isEditing = editingLibId === item.id;
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-50/70 dark:bg-[#0B0F19]/70"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => toggleLibraryPlay(item)}
                        aria-label={isPlaying ? `Pause ${item.name}` : `Play ${item.name}`}
                        className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0 hover:bg-indigo-500"
                      >
                        {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      </button>

                      <div className="min-w-0 flex-1">
                        {isEditing ? (
                          <div className="flex items-center gap-2">
                            <input
                              value={editingLibName}
                              onChange={(e) => setEditingLibName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void handleRenameCommit(item.id);
                                if (e.key === 'Escape') setEditingLibId(null);
                              }}
                              autoFocus
                              className="px-2 py-1 text-xs rounded border border-indigo-500 bg-white dark:bg-[#141925] text-slate-900 dark:text-white flex-1 min-w-0"
                            />
                            <button
                              type="button"
                              onClick={() => void handleRenameCommit(item.id)}
                              className="p-1 text-emerald-500 hover:opacity-80"
                              aria-label="Save name"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingLibId(null)}
                              className="p-1 text-slate-400 hover:text-slate-600"
                              aria-label="Cancel rename"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                              {item.name}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              {item.createdAt ? new Date(item.createdAt).toLocaleString() : 'Saved locally'}
                              {' · '}
                              {item.mimeType?.includes('wav') ? 'WAV' : 'MP3'}
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    {!isEditing && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingLibId(item.id);
                            setEditingLibName(item.name);
                          }}
                          aria-label={`Rename ${item.name}`}
                          className="p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDownloadLibraryItem(item)}
                          aria-label={`Download ${item.name}`}
                          className="p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1C2232]"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteLibraryItem(item)}
                          aria-label={`Delete ${item.name}`}
                          className="p-2 rounded-lg border border-slate-200 dark:border-[#242B3D] text-slate-500 hover:text-rose-500 hover:border-rose-500/40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </StudioLayout>
  );
}
