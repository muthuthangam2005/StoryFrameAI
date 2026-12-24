import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FileUp, Loader2, Sparkles } from 'lucide-react';
import { StudioLayout } from '../../components/StudioLayout';
import { VideoStepSwitcher } from '../../components/VideoStepSwitcher';
import { ModelSelectWithQuota } from '../../components/ModelSelectWithQuota';
import { useAuth } from '../../context/AuthContext';
import { useProjects } from '../../context/ProjectContext';
import { useToast } from '../../context/ToastContext';
import { makeModelKey, parseModelKey, useProviderData } from '../../hooks/useProviderData';
import { apiRequest } from '../../lib/apiClient';
import { extractDocumentContent } from '../../lib/documentExtractor';
import { VIDEO_MAX_SCENES } from '../../../shared/studioLimits';
import type { QuotaSnapshot, SceneItem, SourceFidelity } from '../../types/storyframe';

const STORY_STYLES = [
  'Adventure',
  'Fantasy',
  'Mystery',
  'Horror',
  'Romance',
  'Comedy',
  'Educational',
  'Historical',
  'Science fiction',
  "Children's story",
  'Documentary',
  'Inspirational',
];

export function DocumentToStoryPage() {
  const { profile } = useAuth();
  const { createAndSelectProject } = useProjects();
  const { notify } = useToast();
  const navigate = useNavigate();

  const {
    providers,
    models,
    vaultStatuses,
    usageSnapshots,
    updateVaultStatus,
    updateQuotaSnapshot,
  } = useProviderData();

  const [selectedModelKey, setSelectedModelKey] = useState(makeModelKey('gemini', 'gemini-helium'));
  const [extractedText, setExtractedText] = useState('');
  const [extractInfo, setExtractInfo] = useState('');
  const [extracting, setExtracting] = useState(false);

  const [fidelity, setFidelity] = useState<SourceFidelity>('faithful');
  const [style, setStyle] = useState('Educational');
  const [length, setLength] = useState<'Short' | 'Medium' | 'Long' | 'Epic' | 'Custom'>('Medium');
  const [customWordCount, setCustomWordCount] = useState(1200);
  const [audience, setAudience] = useState('Students & General Readers');
  const [language, setLanguage] = useState('English');
  const [profileSynced, setProfileSynced] = useState(false);
  const [tone, setTone] = useState('Clear & Engaging');
  const [sceneCount, setSceneCount] = useState(8);
  const [characterCount, setCharacterCount] = useState(3);
  const [narrationStyle, setNarrationStyle] = useState('Documentary Narrator');
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (profile && !profileSynced) {
      if (profile.defaultLanguage) setLanguage(profile.defaultLanguage);
      if (profile.defaultAudience) setAudience(profile.defaultAudience);
      setProfileSynced(true);
    }
  }, [profile, profileSynced]);

  const textModels = models.filter((m) => m.task === 'text');
  const parsedSelection = parseModelKey(selectedModelKey);
  const activeModel =
    textModels.find((m) => m.provider === parsedSelection.provider && m.id === parsedSelection.modelId) ||
    textModels[0];
  const supportedLangs = activeModel?.supportedLanguages || [{ code: 'English', label: 'English' }];

  // Reset language safely if switching to a model that does not list the current language
  useEffect(() => {
    if (supportedLangs.length && !supportedLangs.some((l) => l.code === language)) {
      setLanguage(supportedLangs[0].code);
    }
  }, [selectedModelKey, supportedLangs, language]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setExtracting(true);
    setErrorMsg('');
    try {
      const res = await extractDocumentContent(file);
      setExtractedText(res.text);
      setExtractInfo(
        `Extracted ${res.text.length.toLocaleString()} characters via ${res.sourceKind.toUpperCase()}${
          res.pageCount ? ` (${res.pageCount} pages)` : ''
        }`,
      );
      notify('Document extracted. Review the text below before generating.', 'success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to extract document.');
    } finally {
      setExtracting(false);
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extractedText.trim()) {
      setErrorMsg('Please upload a document or paste source text first.');
      return;
    }
    setGenerating(true);
    setErrorMsg('');
    try {
      const provider = activeModel?.provider || parsedSelection.provider;
      const modelId = activeModel?.id || parsedSelection.modelId;

      const result = await apiRequest<{
        title: string;
        summary: string;
        setting: string;
        characters: Array<{ name: string; role: string; visualDescription: string }>;
        beginning: string;
        mainEvents: string;
        climax: string;
        ending: string;
        storyBody: string;
        narrationScript: string;
        scenes: Array<Omit<SceneItem, 'id'>>;
        providerMeta: { provider: string; model: string; usedByok?: boolean };
        quota?: QuotaSnapshot;
      }>('/api/ai/story', {
        method: 'POST',
        body: {
          sourceText: extractedText.slice(0, 75000),
          fidelity,
          style: style.trim() || 'Educational',
          length,
          customWordCount: length === 'Custom' ? Math.max(150, Math.min(8000, Math.round(customWordCount || 1200))) : undefined,
          audience: audience.trim() || 'Students & General Readers',
          language: language.trim() || 'English',
          tone: tone.trim() || 'Clear & Engaging',
          sceneCount: Math.max(2, Math.min(VIDEO_MAX_SCENES, Math.round(sceneCount || 8))),
          characterCount: Math.max(1, Math.min(20, Math.round(characterCount || 3))),
          narrationStyle: narrationStyle.trim() || 'Documentary Narrator',
          provider,
          model: modelId,
        },
      });

      updateQuotaSnapshot(result.quota);

      const scenesWithIds: SceneItem[] = (result.scenes || []).map((s, idx) => ({
        ...s,
        id: `sc_${Date.now()}_${idx + 1}`,
      }));

      await createAndSelectProject({
        title: result.title,
        type: 'document',
        summary: result.summary,
        sourceText: extractedText.slice(0, 40000),
        sourceFidelity: fidelity,
        style,
        tone,
        audience,
        language,
        narrationStyle,
        beginning: result.beginning,
        mainEvents: result.mainEvents,
        climax: result.climax,
        ending: result.ending,
        storyBody: result.storyBody,
        characters: result.characters || [],
        scenes: scenesWithIds,
        providerMeta: result.providerMeta,
      });

      notify('Document converted into a Video story.', 'success');
      navigate('/app/video/edit');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Story generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  return (
    <StudioLayout title="Video — Upload Document" domain="video">
      <div className="max-w-5xl space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Document to Video Story</h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              Upload a PDF, Word (.docx), TXT file, or image containing text, inspect it, and turn it into scenes.
            </p>
          </div>
          <VideoStepSwitcher group="story" />
        </div>

        {errorMsg && (
          <div className="p-4 rounded-xl border border-rose-500/40 bg-rose-500/10 text-sm text-rose-700 dark:text-rose-200">
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleGenerate} className="space-y-6">
          <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  01. Upload Source File or Paste Text
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Supports PDF, DOCX, TXT (max 10 MB) and PNG, JPEG, WebP OCR images (max 8 MB)
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 dark:border-[#242B3D] hover:bg-slate-100 dark:hover:bg-[#1C2232] cursor-pointer whitespace-nowrap">
                {extracting ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileUp className="w-4 h-4" />}
                <span>{extracting ? 'Extracting...' : 'Choose File'}</span>
                <input
                  type="file"
                  accept=".pdf,.docx,.txt,.md,.png,.jpg,.jpeg,.webp"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            </div>

            {extractInfo && (
              <div className="text-xs font-mono-num text-cyan-700 dark:text-cyan-400">{extractInfo}</div>
            )}

            <textarea
              rows={7}
              value={extractedText}
              onChange={(e) => setExtractedText(e.target.value)}
              placeholder="Extracted document text will appear here. You can also paste lecture notes, articles, or manuscripts directly..."
              className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
            />
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] p-6 space-y-5">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              02. Adaptation Mode & Story Configuration
            </h2>

            <div className="grid sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setFidelity('faithful')}
                className={`p-4 rounded-xl border text-left transition-colors ${
                  fidelity === 'faithful'
                    ? 'border-indigo-500 bg-indigo-500/10'
                    : 'border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232]'
                }`}
              >
                <div className="text-sm font-semibold text-slate-900 dark:text-white">
                  Faithful Adaptation (Fact-Preserving)
                </div>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  Preserves educational and factual accuracy from the uploaded document without inventing unsupported claims.
                </p>
              </button>
              <button
                type="button"
                onClick={() => setFidelity('creative')}
                className={`p-4 rounded-xl border text-left transition-colors ${
                  fidelity === 'creative'
                    ? 'border-indigo-500 bg-indigo-500/10'
                    : 'border-slate-200 dark:border-[#242B3D] hover:bg-slate-50 dark:hover:bg-[#1C2232]'
                }`}
              >
                <div className="text-sm font-semibold text-slate-900 dark:text-white">
                  Creative Adaptation
                </div>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  Reimagines themes, characters, and events from your source text into an original narrative.
                </p>
              </button>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Story Style
                </label>
                <select
                  value={style}
                  onChange={(e) => setStyle(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                >
                  {STORY_STYLES.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Story Length
                </label>
                <select
                  value={length}
                  onChange={(e) => setLength(e.target.value as 'Short' | 'Medium' | 'Long' | 'Epic' | 'Custom')}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                >
                  <option value="Short">Short</option>
                  <option value="Medium">Medium</option>
                  <option value="Long">Long</option>
                  <option value="Epic">Epic (Long-form 30–50 scenes)</option>
                  <option value="Custom">Custom</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Target Audience
                </label>
                <input
                  value={audience}
                  onChange={(e) => setAudience(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Language
                </label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                >
                  {supportedLangs.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Tone
                </label>
                <input
                  value={tone}
                  onChange={(e) => setTone(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1 tabular-nums">
                  Scenes ({sceneCount}/{VIDEO_MAX_SCENES})
                </label>
                <input
                  type="number"
                  min={2}
                  max={VIDEO_MAX_SCENES}
                  value={sceneCount}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) {
                      setSceneCount(Math.max(2, Math.min(VIDEO_MAX_SCENES, Math.round(v))));
                    }
                  }}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white font-mono-num"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Character Count
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={characterCount}
                  onChange={(e) => setCharacterCount(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white font-mono-num"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Narration Style
                </label>
                <input
                  value={narrationStyle}
                  onChange={(e) => setNarrationStyle(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white"
                />
              </div>
            </div>

            {length === 'Custom' && (
              <div className="max-w-xs">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Custom Target Word Count (150–8,000)
                </label>
                <input
                  type="number"
                  min={150}
                  max={8000}
                  value={customWordCount}
                  onChange={(e) => setCustomWordCount(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-[#242B3D] bg-slate-50 dark:bg-[#0B0F19] text-slate-900 dark:text-white font-mono-num"
                />
              </div>
            )}

            <ModelSelectWithQuota
              label="AI Provider & Model"
              task="text"
              models={models}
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

            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={generating}
                className="inline-flex items-center gap-2 px-6 py-2.5 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                <span>{generating ? 'Converting Document...' : 'Generate Story from Document'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </StudioLayout>
  );
}
