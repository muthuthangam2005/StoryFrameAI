import React from 'react';
import { AlertTriangle, RefreshCw, Sparkles } from 'lucide-react';
import type { AiHordeJobPhase, AiHordeSuggestedConfig } from '../lib/aiHordeClient';

export function formatHordePhaseLabel(phase: AiHordeJobPhase): string {
  switch (phase) {
    case 'submitting':
      return 'Submitting';
    case 'queued':
      return 'Queued';
    case 'generating':
      return 'Processing';
    case 'fetching':
      return 'Retrieving';
    case 'completed':
      return 'Completed';
    case 'unavailable':
      return 'Unavailable';
    case 'cancelled':
      return 'Cancelled';
    case 'failed':
      return 'Failed';
    default:
      return 'Ready';
  }
}

export interface AiHordeRecoveryCardProps {
  message: string;
  code?: string;
  requiredKudos?: number;
  suggestedConfig: AiHordeSuggestedConfig;
  retrying?: boolean;
  onRetryPreset: (config: AiHordeSuggestedConfig) => void;
  onDismiss?: () => void;
  compact?: boolean;
}

export function AiHordeRecoveryCard({
  message,
  code,
  requiredKudos,
  suggestedConfig,
  retrying = false,
  onRetryPreset,
  onDismiss,
  compact = false,
}: AiHordeRecoveryCardProps) {
  const isKudos = code === 'INSUFFICIENT_KUDOS';
  const isUnavailable = code === 'NO_WORKERS';

  const heading = isKudos
    ? 'Exceeded free AI Horde budget'
    : isUnavailable
      ? 'Selected worker model unavailable'
      : 'Lower-cost free preset available';

  return (
    <div
      role="alert"
      className={`rounded-lg border border-amber-500/35 bg-amber-50/90 dark:bg-amber-500/10 text-amber-950 dark:text-amber-100 ${
        compact ? 'p-2.5 text-[11px] space-y-2' : 'p-3.5 text-xs space-y-2.5'
      }`}
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-1 min-w-0">
          <p className="font-semibold text-amber-900 dark:text-amber-200">{heading}</p>
          <p className="text-amber-800/90 dark:text-amber-100/85 leading-relaxed">{message}</p>
          {typeof requiredKudos === 'number' && requiredKudos > 0 && (
            <p className="font-mono-num text-[11px] text-amber-800 dark:text-amber-300">
              Upstream requirement: {requiredKudos.toFixed(2)} kudos
            </p>
          )}
        </div>
      </div>

      <div className="rounded-md border border-amber-500/25 bg-white/80 dark:bg-[#10141F] px-2.5 py-2 text-[11px] text-slate-700 dark:text-slate-300 space-y-0.5">
        <div className="font-medium text-slate-900 dark:text-white flex items-center gap-1.5">
          <Sparkles className="w-3 h-3 text-indigo-500" />
          Suggested free preset (prompt kept unchanged)
        </div>
        <div className="font-mono-num text-slate-600 dark:text-slate-400">
          {suggestedConfig.width}×{suggestedConfig.height} · {suggestedConfig.steps} steps ·{' '}
          {suggestedConfig.samplerName} · {suggestedConfig.model === 'auto' ? 'Auto active worker' : suggestedConfig.model} · downgrade enabled
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={retrying}
          onClick={() => onRetryPreset(suggestedConfig)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white disabled:opacity-50 transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
          <span>Retry with Free Settings</span>
        </button>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-amber-500/30 text-amber-900 dark:text-amber-200 hover:bg-amber-500/10"
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}
