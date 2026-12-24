import React, { useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  Bold,
  Eye,
  Heading2,
  Heading3,
  Italic,
  List,
  PencilLine,
  Quote,
  Redo2,
  Replace,
  Search,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { countBookWords } from '../lib/bookModel';

export type BookAssistAction = 'continue' | 'rewrite' | 'expand' | 'summarize' | 'grammar';

export interface BookSelectionPayload {
  action: BookAssistAction;
  selectedText: string;
  selectionStart: number;
  selectionEnd: number;
  isWholeChapter: boolean;
}

interface BookRichEditorProps {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  disabled?: boolean;
  onAssist?: (payload: BookSelectionPayload) => void;
  assisting?: boolean;
  onFindReplaceAllInBook?: (find: string, replaceWith: string, caseSensitive: boolean) => number;
  countInBook?: (needle: string, caseSensitive: boolean) => number;
  fontFamily?: 'serif' | 'sans' | 'mono';
}

type AlignMode = 'left' | 'center' | 'justify';

function renderInlineSafe(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={`b_${keyIdx++}`}>{token.slice(2, -2)}</strong>);
    } else {
      parts.push(<em key={`i_${keyIdx++}`}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

export function BookRichEditor({
  value,
  onChange,
  placeholder = 'Start writing your chapter here, or click "Generate Chapter" above...',
  disabled = false,
  onAssist,
  assisting = false,
  onFindReplaceAllInBook,
  countInBook,
  fontFamily = 'serif',
}: BookRichEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectionRangeRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const [selectionLen, setSelectionLen] = useState(0);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const [previewMode, setPreviewMode] = useState(false);
  const [align, setAlign] = useState<AlignMode>('left');
  const [showFind, setShowFind] = useState(false);
  const [findTerm, setFindTerm] = useState('');
  const [replaceTerm, setReplaceTerm] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [findFeedback, setFindFeedback] = useState<string | null>(null);

  const stats = useMemo(() => {
    const words = countBookWords(value);
    const chars = value.length;
    return {
      words,
      chars,
      readMin: Math.max(1, Math.round(words / 230)),
    };
  }, [value]);

  const chapterMatches = useMemo(() => {
    const clean = findTerm.trim();
    if (!clean) return 0;
    const hay = caseSensitive ? value : value.toLowerCase();
    const target = caseSensitive ? clean : clean.toLowerCase();
    let count = 0;
    let idx = 0;
    while (idx <= hay.length) {
      const hit = hay.indexOf(target, idx);
      if (hit === -1) break;
      count += 1;
      idx = hit + target.length;
    }
    return count;
  }, [caseSensitive, findTerm, value]);

  const bookMatches = useMemo(() => {
    if (!findTerm.trim() || !countInBook) return null;
    return countInBook(findTerm, caseSensitive);
  }, [caseSensitive, countInBook, findTerm]);

  const pushHistoryAndChange = (next: string) => {
    if (next === value) return;
    setUndoStack((prev) => [...prev.slice(-39), value]);
    setRedoStack([]);
    onChange(next);
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const previous = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev, value]);
    onChange(previous);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev, value]);
    onChange(next);
  };

  const wrapSelection = (before: string, after: string, fallbackText = 'text') => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = value.slice(start, end) || fallbackText;
    const next = value.slice(0, start) + before + selected + after + value.slice(end);
    pushHistoryAndChange(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };

  const prefixSelectedLines = (prefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const nextNewline = value.indexOf('\n', end);
    const lineEnd = nextNewline === -1 ? value.length : nextNewline;
    const block = value.slice(lineStart, lineEnd);
    const updated = block
      .split('\n')
      .map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : `${prefix}${line}`))
      .join('\n');
    const next = value.slice(0, lineStart) + updated + value.slice(lineEnd);
    pushHistoryAndChange(next);
  };

  const syncSelectionState = () => {
    const el = textareaRef.current;
    if (!el) return;
    const start = Math.max(0, Math.min(value.length, el.selectionStart ?? 0));
    const end = Math.max(start, Math.min(value.length, el.selectionEnd ?? start));
    selectionRangeRef.current = { start, end };
    setSelectionLen(end > start && value.slice(start, end).trim() ? end - start : 0);
  };

  const buildSelectionPayload = (action: BookAssistAction): BookSelectionPayload => {
    const el = textareaRef.current;
    const liveStart = el ? Math.max(0, Math.min(value.length, el.selectionStart ?? 0)) : selectionRangeRef.current.start;
    const liveEnd = el ? Math.max(liveStart, Math.min(value.length, el.selectionEnd ?? liveStart)) : selectionRangeRef.current.end;
    const range =
      liveEnd > liveStart
        ? { start: liveStart, end: liveEnd }
        : selectionRangeRef.current.end > selectionRangeRef.current.start
          ? {
              start: Math.max(0, Math.min(value.length, selectionRangeRef.current.start)),
              end: Math.max(0, Math.min(value.length, selectionRangeRef.current.end)),
            }
          : { start: 0, end: value.length };

    const slice = value.slice(range.start, range.end);
    if (range.end > range.start && slice.trim().length > 0) {
      return {
        action,
        selectedText: slice,
        selectionStart: range.start,
        selectionEnd: range.end,
        isWholeChapter: range.start === 0 && range.end === value.length,
      };
    }
    return {
      action,
      selectedText: value,
      selectionStart: 0,
      selectionEnd: value.length,
      isWholeChapter: true,
    };
  };

  const handleReplaceInChapter = () => {
    const clean = findTerm.trim();
    if (!clean) return;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, caseSensitive ? 'g' : 'gi');
    let replaced = 0;
    const next = value.replace(regex, () => {
      replaced += 1;
      return replaceTerm;
    });
    if (replaced > 0) {
      pushHistoryAndChange(next);
      setFindFeedback(`Replaced ${replaced} in this chapter.`);
    } else {
      setFindFeedback('No matches in this chapter.');
    }
  };

  const handleReplaceWholeBook = () => {
    if (!onFindReplaceAllInBook || !findTerm.trim()) return;
    const count = onFindReplaceAllInBook(findTerm, replaceTerm, caseSensitive);
    setFindFeedback(count > 0 ? `Replaced ${count} across the book.` : 'No matches found.');
  };

  const fontClass =
    fontFamily === 'sans' ? 'font-sans' : fontFamily === 'mono' ? 'font-mono' : 'font-serif';
  const alignClass =
    align === 'center' ? 'text-center' : align === 'justify' ? 'text-justify' : 'text-left';

  return (
    <div className="rounded-xl border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] overflow-hidden flex flex-col">
      {/* Formatting Toolbar */}
      <div className="flex flex-wrap items-center gap-1 px-2.5 py-2 border-b border-slate-200 dark:border-[#242B3D] bg-slate-50/80 dark:bg-[#10141F]">
        <button
          type="button"
          title="Heading 2"
          disabled={previewMode || disabled}
          onClick={() => prefixSelectedLines('## ')}
          className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-[#1C2232] text-slate-600 dark:text-slate-300 disabled:opacity-40"
        >
          <Heading2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Heading 3"
          disabled={previewMode || disabled}
          onClick={() => prefixSelectedLines('### ')}
          className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-[#1C2232] text-slate-600 dark:text-slate-300 disabled:opacity-40"
        >
          <Heading3 className="w-3.5 h-3.5" />
        </button>
        <span className="w-px h-4 bg-slate-300 dark:bg-[#242B3D] mx-0.5" />
        <button
          type="button"
          title="Bold"
          disabled={previewMode || disabled}
          onClick={() => wrapSelection('**', '**', 'bold text')}
          className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-[#1C2232] text-slate-600 dark:text-slate-300 disabled:opacity-40"
        >
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Italic"
          disabled={previewMode || disabled}
          onClick={() => wrapSelection('*', '*', 'italic text')}
          className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-[#1C2232] text-slate-600 dark:text-slate-300 disabled:opacity-40"
        >
          <Italic className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Bullet list"
          disabled={previewMode || disabled}
          onClick={() => prefixSelectedLines('- ')}
          className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-[#1C2232] text-slate-600 dark:text-slate-300 disabled:opacity-40"
        >
          <List className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Blockquote"
          disabled={previewMode || disabled}
          onClick={() => prefixSelectedLines('> ')}
          className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-[#1C2232] text-slate-600 dark:text-slate-300 disabled:opacity-40"
        >
          <Quote className="w-3.5 h-3.5" />
        </button>
        <span className="w-px h-4 bg-slate-300 dark:bg-[#242B3D] mx-0.5" />
        <button
          type="button"
          title="Align left"
          onClick={() => setAlign('left')}
          className={`p-1.5 rounded ${align === 'left' ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1C2232]'}`}
        >
          <AlignLeft className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Align center"
          onClick={() => setAlign('center')}
          className={`p-1.5 rounded ${align === 'center' ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1C2232]'}`}
        >
          <AlignCenter className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Justify"
          onClick={() => setAlign('justify')}
          className={`p-1.5 rounded ${align === 'justify' ? 'bg-indigo-600 text-white' : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1C2232]'}`}
        >
          <AlignJustify className="w-3.5 h-3.5" />
        </button>
        <span className="w-px h-4 bg-slate-300 dark:bg-[#242B3D] mx-0.5" />
        <button
          type="button"
          title="Undo"
          disabled={undoStack.length === 0 || disabled}
          onClick={handleUndo}
          className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-[#1C2232] text-slate-600 dark:text-slate-300 disabled:opacity-35"
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title="Redo"
          disabled={redoStack.length === 0 || disabled}
          onClick={handleRedo}
          className="p-1.5 rounded hover:bg-slate-200/70 dark:hover:bg-[#1C2232] text-slate-600 dark:text-slate-300 disabled:opacity-35"
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              setShowFind((v) => !v);
              setFindFeedback(null);
            }}
            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded ${
              showFind
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1C2232]'
            }`}
          >
            <Search className="w-3 h-3" />
            Find
          </button>
          <button
            type="button"
            onClick={() => setPreviewMode((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded ${
              previewMode
                ? 'bg-indigo-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-[#1C2232]'
            }`}
          >
            {previewMode ? <PencilLine className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
            {previewMode ? 'Edit' : 'Preview'}
          </button>
        </div>
      </div>

      {/* Find & Replace Drawer */}
      {showFind && (
        <div className="px-3 py-2.5 border-b border-slate-200 dark:border-[#242B3D] bg-indigo-50/40 dark:bg-[#0E1320] flex flex-wrap items-center gap-2 text-xs">
          <input
            value={findTerm}
            onChange={(e) => {
              setFindTerm(e.target.value);
              setFindFeedback(null);
            }}
            placeholder="Find text..."
            aria-label="Find text"
            className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-900 dark:text-slate-100 w-36 sm:w-44"
          />
          <input
            value={replaceTerm}
            onChange={(e) => setReplaceTerm(e.target.value)}
            placeholder="Replace with..."
            aria-label="Replace with"
            className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-900 dark:text-slate-100 w-36 sm:w-44"
          />
          <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={caseSensitive}
              onChange={(e) => setCaseSensitive(e.target.checked)}
              className="rounded"
            />
            Match case
          </label>
          <button
            type="button"
            disabled={!findTerm.trim()}
            onClick={handleReplaceInChapter}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-indigo-600 text-white font-medium hover:bg-indigo-500 disabled:opacity-40"
          >
            <Replace className="w-3 h-3" />
            Replace Chapter
          </button>
          {onFindReplaceAllInBook && (
            <button
              type="button"
              disabled={!findTerm.trim()}
              onClick={handleReplaceWholeBook}
              className="px-2.5 py-1.5 rounded border border-slate-300 dark:border-[#242B3D] text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-[#1C2232] disabled:opacity-40"
            >
              Replace Book
            </button>
          )}
          <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
            {findTerm.trim()
              ? `${chapterMatches} here${bookMatches !== null ? ` · ${bookMatches} book` : ''}`
              : ''}
            {findFeedback ? ` · ${findFeedback}` : ''}
          </span>
          <button
            type="button"
            aria-label="Close find bar"
            onClick={() => setShowFind(false)}
            className="ml-auto p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Editor Surface or Safe Formatted Preview */}
      {previewMode ? (
        <div
          className={`min-h-[360px] max-h-[600px] overflow-y-auto px-6 py-5 space-y-3 text-[15px] leading-relaxed text-slate-800 dark:text-slate-100 ${fontClass} ${alignClass}`}
        >
          {value.trim() ? (
            value
              .split(/\n{2,}/)
              .map((b) => b.trim())
              .filter(Boolean)
              .map((block, idx) => {
                if (block.startsWith('## ')) {
                  return (
                    <h2 key={idx} className="text-xl font-bold pt-2 text-slate-900 dark:text-white">
                      {renderInlineSafe(block.slice(3))}
                    </h2>
                  );
                }
                if (block.startsWith('### ')) {
                  return (
                    <h3 key={idx} className="text-lg font-semibold pt-1 text-slate-900 dark:text-white">
                      {renderInlineSafe(block.slice(4))}
                    </h3>
                  );
                }
                if (block.startsWith('> ')) {
                  return (
                    <blockquote
                      key={idx}
                      className="border-l-2 border-indigo-400 pl-4 italic text-slate-600 dark:text-slate-300"
                    >
                      {renderInlineSafe(block.replace(/^>\s?/gm, ''))}
                    </blockquote>
                  );
                }
                const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
                if (lines.every((l) => /^[-*]\s+/.test(l))) {
                  return (
                    <ul key={idx} className="list-disc pl-6 space-y-1">
                      {lines.map((l, li) => (
                        <li key={li}>{renderInlineSafe(l.replace(/^[-*]\s+/, ''))}</li>
                      ))}
                    </ul>
                  );
                }
                return <p key={idx}>{renderInlineSafe(block)}</p>;
              })
          ) : (
            <p className="text-slate-400 italic">Nothing written yet for this chapter.</p>
          )}
        </div>
      ) : (
        <textarea
          ref={textareaRef}
          value={value}
          disabled={disabled}
          onChange={(e) => {
            pushHistoryAndChange(e.target.value);
            selectionRangeRef.current = { start: 0, end: 0 };
            setSelectionLen(0);
          }}
          onSelect={syncSelectionState}
          onKeyUp={syncSelectionState}
          onMouseUp={syncSelectionState}
          placeholder={placeholder}
          rows={16}
          className={`w-full min-h-[360px] resize-y px-5 py-4 text-[15px] leading-relaxed bg-white dark:bg-[#141925] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none disabled:opacity-60 ${fontClass} ${alignClass}`}
        />
      )}

      {/* Footer: Inline AI actions + Live stats */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-t border-slate-200 dark:border-[#242B3D] bg-slate-50/70 dark:bg-[#10141F] text-[11px]">
        {onAssist ? (
          <div className="flex flex-wrap items-center gap-1">
            <Sparkles className="w-3 h-3 text-indigo-500 mr-0.5" />
            {(
              [
                { id: 'continue', label: 'Continue' },
                { id: 'rewrite', label: 'Rewrite' },
                { id: 'expand', label: 'Expand' },
                { id: 'grammar', label: 'Grammar' },
                { id: 'summarize', label: 'Summarize' },
              ] as const
            ).map((act) => (
              <button
                key={act.id}
                type="button"
                disabled={assisting || !value.trim()}
                onClick={() => onAssist(buildSelectionPayload(act.id))}
                className="px-2 py-0.5 rounded border border-slate-200 dark:border-[#242B3D] bg-white dark:bg-[#141925] text-slate-700 dark:text-slate-200 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400 disabled:opacity-40"
              >
                {act.label}
              </button>
            ))}
            <span className="ml-1 text-[10px] text-slate-500 dark:text-slate-400">
              {selectionLen > 0 ? `(${selectionLen.toLocaleString()} chars selected)` : '(whole chapter)'}
            </span>
          </div>
        ) : (
          <span className="text-slate-400">Markdown headings, bold, italic &amp; quotes supported</span>
        )}

        <div className="flex items-center gap-3 text-slate-500 dark:text-slate-400 font-mono-num">
          <span>{stats.words.toLocaleString()} words</span>
          <span>{stats.chars.toLocaleString()} chars</span>
          <span>~{stats.readMin} min read</span>
        </div>
      </div>
    </div>
  );
}
