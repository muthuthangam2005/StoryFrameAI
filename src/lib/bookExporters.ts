import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import {
  AlignmentType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  TextRun,
} from 'docx';
import { downloadBlob, sanitizeFilename } from './exporters';
import {
  BOOK_PAGE_SIZES,
  parseBookMeta,
  readBookChapters,
  type BookChapter,
  type BookDocumentMeta,
  type BookFontFamily,
} from './bookModel';
import type { ComicPage, StockImageAttribution, StoryProject } from '../types/storyframe';

export interface BookExportOptions {
  printFriendly?: boolean;
}

function detectImageType(dataUrl: string): 'PNG' | 'JPEG' {
  if (/^data:image\/jpe?g/i.test(dataUrl)) return 'JPEG';
  return 'PNG';
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array | null {
  try {
    const base64 = dataUrl.split(',')[1];
    if (!base64) return null;
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function dataUrlMime(dataUrl: string): 'image/png' | 'image/jpeg' {
  if (/^data:image\/jpe?g/i.test(dataUrl)) return 'image/jpeg';
  return 'image/png';
}

function formatAttributionText(attr?: StockImageAttribution): string {
  if (!attr) return '';
  return `${attr.provider === 'unsplash' ? 'Photo by' : 'Image by'} ${attr.photographer} on ${attr.sourceName}`;
}

function mapPdfFont(font: BookFontFamily): 'times' | 'helvetica' | 'courier' {
  if (font === 'sans') return 'helvetica';
  if (font === 'mono') return 'courier';
  return 'times';
}

function mapDocxFont(font: BookFontFamily): string {
  if (font === 'sans') return 'Calibri';
  if (font === 'mono') return 'Courier New';
  return 'Georgia';
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Strips light inline markdown markers for clean print/PDF/DOCX text runs while preserving headings and paragraphs.
 */
function stripInlineMarkdown(line: string): string {
  return line
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/_(.+?)_/g, '$1');
}

/**
 * Renders basic markdown (**bold**, *italic*) safely as XHTML inside EPUB files without raw HTML injection.
 */
function markdownInlineToXhtml(raw: string): string {
  const escaped = escapeXml(raw);
  return escaped
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>');
}

function paragraphsToXhtml(raw: string): string {
  const blocks = raw
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length === 0) return '<p></p>';
  return blocks
    .map((block) => {
      if (block.startsWith('### ')) {
        return `<h3>${markdownInlineToXhtml(block.slice(4))}</h3>`;
      }
      if (block.startsWith('## ')) {
        return `<h2>${markdownInlineToXhtml(block.slice(3))}</h2>`;
      }
      if (block.startsWith('> ')) {
        return `<blockquote><p>${markdownInlineToXhtml(block.replace(/^>\s?/gm, ''))}</p></blockquote>`;
      }
      const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.every((l) => /^[-*]\s+/.test(l))) {
        const items = lines.map((l) => `<li>${markdownInlineToXhtml(l.replace(/^[-*]\s+/, ''))}</li>`).join('');
        return `<ul>${items}</ul>`;
      }
      return `<p>${lines.map((l) => markdownInlineToXhtml(l)).join('<br />')}</p>`;
    })
    .join('\n');
}

async function normalizeImageForEmbed(
  src: string,
  maxWidth = 1100,
  grayscale = false,
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return null;
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const scale = img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
        const width = Math.max(1, Math.round(img.naturalWidth * scale));
        const height = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        if (grayscale && 'filter' in ctx) {
          ctx.filter = 'grayscale(100%) contrast(105%)';
        }
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL(grayscale ? 'image/jpeg' : 'image/png', 0.9);
        resolve({ dataUrl, width, height });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export function buildBookPagesFallback(project: StoryProject): ComicPage[] {
  if (project.comicPages && project.comicPages.length > 0) {
    return project.comicPages;
  }
  return [
    {
      id: 'cover_fallback',
      pageNumber: 1,
      layout: '2-panel',
      bookLayout: 'cover',
      title: project.title,
      bodyText: project.summary || '',
      caption: [project.style, project.tone, project.audience].filter(Boolean).join(' · '),
      panels: [],
    },
  ];
}

/**
 * Generates a professionally paginated PDF Blob using selected print size, typography, front/back matter, TOC, and illustrations.
 */
export async function buildBookPdfBlob(
  project: StoryProject,
  chapters: BookChapter[],
  meta: BookDocumentMeta,
  mediaMap: Map<string, string>,
  options: BookExportOptions = {},
): Promise<Blob> {
  const printFriendly = Boolean(options.printFriendly);
  const spec = BOOK_PAGE_SIZES[meta.layout.pageSize] || BOOK_PAGE_SIZES['6x9'];
  const doc = new jsPDF({
    unit: 'pt',
    format: [spec.widthPt, spec.heightPt],
  });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = Math.max(36, Math.min(84, meta.layout.marginPt + (printFriendly ? 10 : 0)));
  const contentW = pageW - margin * 2;
  const pdfFont = mapPdfFont(meta.layout.fontFamily);
  const baseFontSize = meta.layout.fontSizePt;
  const lineStep = baseFontSize * meta.layout.lineHeight;
  const paraGap = meta.layout.paragraphSpacingPt;
  const primaryColor: [number, number, number] = printFriendly ? [0, 0, 0] : [15, 23, 42];
  const mutedColor: [number, number, number] = printFriendly ? [70, 70, 70] : [100, 116, 139];

  const hasContentPages: number[] = [];
  let pageCreated = false;

  const ensureNewPage = () => {
    if (pageCreated) doc.addPage();
    pageCreated = true;
  };

  // 1. Cover / Title Page
  if (meta.layout.includeCoverPage) {
    ensureNewPage();
    const coverSrc = meta.coverMediaAssetId ? mediaMap.get(meta.coverMediaAssetId) : undefined;
    const coverImg = coverSrc ? await normalizeImageForEmbed(coverSrc, 1200, printFriendly) : null;

    doc.setFont(pdfFont, 'bold');
    doc.setTextColor(...primaryColor);
    doc.setFontSize(Math.min(30, Math.round(pageW / 16)));
    const titleLines = doc.splitTextToSize(project.title || 'Untitled Book', contentW) as string[];
    let y = coverImg ? margin + 36 : pageH * 0.28;
    doc.text(titleLines, pageW / 2, y, { align: 'center' });
    y += titleLines.length * Math.min(36, Math.round(pageW / 14)) + 8;

    if (meta.subtitle) {
      doc.setFont(pdfFont, 'italic');
      doc.setFontSize(baseFontSize + 3);
      doc.setTextColor(...mutedColor);
      const subLines = doc.splitTextToSize(meta.subtitle, contentW - 24) as string[];
      doc.text(subLines, pageW / 2, y, { align: 'center' });
      y += subLines.length * (baseFontSize + 7) + 18;
      doc.setTextColor(...primaryColor);
    }

    if (coverImg) {
      const maxH = pageH * 0.44;
      const aspect = coverImg.width / coverImg.height;
      let drawW = contentW * 0.9;
      let drawH = drawW / aspect;
      if (drawH > maxH) {
        drawH = maxH;
        drawW = drawH * aspect;
      }
      doc.addImage(
        coverImg.dataUrl,
        detectImageType(coverImg.dataUrl),
        (pageW - drawW) / 2,
        y,
        drawW,
        drawH,
      );
      y += drawH + 16;
      if (meta.coverAttribution) {
        doc.setFont(pdfFont, 'italic');
        doc.setFontSize(8);
        doc.setTextColor(...mutedColor);
        doc.text(formatAttributionText(meta.coverAttribution), pageW / 2, y, { align: 'center' });
        doc.setTextColor(...primaryColor);
      }
    }

    if (meta.authorName) {
      doc.setFont(pdfFont, 'normal');
      doc.setFontSize(baseFontSize + 2);
      doc.text(`by ${meta.authorName}`, pageW / 2, pageH - margin - 26, { align: 'center' });
    }
  }

  // 2. Copyright Page
  if (meta.layout.includeCopyrightPage) {
    ensureNewPage();
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(...mutedColor);
    const lines = [
      project.title,
      meta.subtitle || '',
      meta.copyrightText ||
        `© ${new Date().getFullYear()} ${meta.authorName || 'Author'}. All rights reserved.`,
      '',
      'Formatted with StoryFrame AI Book Studio.',
      `Edition size: ${spec.label}`,
    ].filter((l) => l !== undefined);
    let cy = pageH * 0.68;
    for (const raw of lines) {
      if (!raw) {
        cy += 10;
        continue;
      }
      const wrapped = doc.splitTextToSize(raw, contentW) as string[];
      doc.text(wrapped, margin, cy);
      cy += wrapped.length * 14;
    }
    doc.setTextColor(...primaryColor);
  }

  // 3. Dedication
  if (meta.layout.includeDedicationPage && meta.dedication.trim()) {
    ensureNewPage();
    doc.setFont(pdfFont, 'italic');
    doc.setFontSize(baseFontSize + 1);
    doc.setTextColor(...primaryColor);
    const dedLines = doc.splitTextToSize(meta.dedication.trim(), contentW * 0.78) as string[];
    doc.text(dedLines, pageW / 2, pageH * 0.42, { align: 'center' });
  }

  // 4. Preface / Introduction
  if (meta.layout.includePrefacePage && meta.preface.trim()) {
    ensureNewPage();
    let y = margin + 28;
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(18);
    doc.setTextColor(...primaryColor);
    doc.text('Preface', margin, y);
    y += 28;
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(baseFontSize);
    for (const para of meta.preface.trim().split(/\n{2,}/)) {
      const wrapped = doc.splitTextToSize(stripInlineMarkdown(para.trim()), contentW) as string[];
      for (const line of wrapped) {
        if (y > pageH - margin - 24) {
          doc.addPage();
          y = margin + 16;
        }
        doc.text(line, margin, y);
        y += lineStep;
      }
      y += paraGap;
    }
  }

  // 5. Table of Contents placeholder page (updated after chapter page numbers are recorded)
  let tocPageNum: number | null = null;
  if (meta.layout.showToc && chapters.length > 0) {
    ensureNewPage();
    tocPageNum = doc.getNumberOfPages();
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(18);
    doc.setTextColor(...primaryColor);
    doc.text('Table of Contents', margin, margin + 28);
  }

  // 6. Chapters
  let yCursor = margin + 24;
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    if (i === 0 || meta.layout.chapterStartNewPage || yCursor > pageH - margin - 140) {
      ensureNewPage();
      yCursor = margin + 32;
    } else {
      yCursor += 28;
    }

    hasContentPages.push(doc.getNumberOfPages());

    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(...mutedColor);
    doc.text(`CHAPTER ${ch.chapterNumber}`, margin, yCursor);
    yCursor += 18;

    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(19);
    doc.setTextColor(...primaryColor);
    const chTitleLines = doc.splitTextToSize(ch.title || `Chapter ${ch.chapterNumber}`, contentW) as string[];
    doc.text(chTitleLines, margin, yCursor);
    yCursor += chTitleLines.length * 23 + 16;

    const rawImg = ch.mediaAssetId ? mediaMap.get(ch.mediaAssetId) : undefined;
    const imgInfo = rawImg ? await normalizeImageForEmbed(rawImg, 1000, printFriendly) : null;

    const drawChapterImage = (maxH: number) => {
      if (!imgInfo) return;
      const aspect = imgInfo.width / imgInfo.height;
      let drawW = contentW;
      let drawH = drawW / aspect;
      if (drawH > maxH) {
        drawH = maxH;
        drawW = drawH * aspect;
      }
      if (yCursor + drawH + 28 > pageH - margin) {
        doc.addPage();
        yCursor = margin + 16;
      }
      doc.addImage(
        imgInfo.dataUrl,
        detectImageType(imgInfo.dataUrl),
        (pageW - drawW) / 2,
        yCursor,
        drawW,
        drawH,
      );
      yCursor += drawH + 10;
      const cap = [ch.imageCaption.trim(), formatAttributionText(ch.imageAttribution)]
        .filter(Boolean)
        .join(' · ');
      if (cap) {
        doc.setFont(pdfFont, 'italic');
        doc.setFontSize(8.5);
        doc.setTextColor(...mutedColor);
        const capLines = doc.splitTextToSize(cap, contentW) as string[];
        doc.text(capLines, pageW / 2, yCursor, { align: 'center' });
        yCursor += capLines.length * 11 + 10;
        doc.setTextColor(...primaryColor);
      } else {
        yCursor += 8;
      }
    };

    if (imgInfo && (ch.imagePosition === 'top' || ch.imagePosition === 'full' || ch.imagePosition === 'split')) {
      drawChapterImage(ch.imagePosition === 'full' ? pageH * 0.56 : Math.min(260, pageH * 0.34));
    }

    const blocks = (ch.content || '')
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);

    for (const block of blocks) {
      const isHeading = block.startsWith('## ') || block.startsWith('### ');
      const isQuote = block.startsWith('> ');
      const cleanBlock = block
        .replace(/^###\s+/, '')
        .replace(/^##\s+/, '')
        .replace(/^>\s?/gm, '');
      const text = stripInlineMarkdown(cleanBlock);

      doc.setFont(pdfFont, isHeading ? 'bold' : isQuote ? 'italic' : 'normal');
      doc.setFontSize(isHeading ? baseFontSize + 2 : baseFontSize);
      doc.setTextColor(...primaryColor);

      const indent = isQuote ? 18 : 0;
      const wrapped = doc.splitTextToSize(text, contentW - indent) as string[];
      for (const line of wrapped) {
        if (yCursor > pageH - margin - 18) {
          doc.addPage();
          yCursor = margin + 18;
        }
        doc.text(line, margin + indent, yCursor);
        yCursor += isHeading ? lineStep + 3 : lineStep;
      }
      yCursor += paraGap;
    }

    if (imgInfo && ch.imagePosition === 'bottom') {
      drawChapterImage(Math.min(260, pageH * 0.34));
    }
  }

  // 7. Back Matter
  if (
    meta.layout.includeBackMatter &&
    (meta.acknowledgements.trim() || meta.authorBio.trim() || meta.backCoverBlurb.trim())
  ) {
    ensureNewPage();
    let y = margin + 32;
    const renderSection = (heading: string, body: string) => {
      if (!body.trim()) return;
      if (y > pageH - margin - 100) {
        doc.addPage();
        y = margin + 32;
      }
      doc.setFont(pdfFont, 'bold');
      doc.setFontSize(14);
      doc.setTextColor(...primaryColor);
      doc.text(heading, margin, y);
      y += 22;
      doc.setFont(pdfFont, 'normal');
      doc.setFontSize(baseFontSize);
      for (const para of body.trim().split(/\n{2,}/)) {
        const wrapped = doc.splitTextToSize(stripInlineMarkdown(para.trim()), contentW) as string[];
        for (const line of wrapped) {
          if (y > pageH - margin - 20) {
            doc.addPage();
            y = margin + 20;
          }
          doc.text(line, margin, y);
          y += lineStep;
        }
        y += paraGap;
      }
      y += 18;
    };
    renderSection('Acknowledgements', meta.acknowledgements);
    renderSection('About the Author', meta.authorBio);
    renderSection('Back Cover Blurb', meta.backCoverBlurb);
  }

  // Fill Table of Contents with exact resolved page numbers
  if (tocPageNum !== null) {
    doc.setPage(tocPageNum);
    let ty = margin + 62;
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(Math.min(11, baseFontSize));
    doc.setTextColor(...primaryColor);
    for (let i = 0; i < chapters.length; i++) {
      if (ty > pageH - margin - 24) break;
      const ch = chapters[i];
      const pg = hasContentPages[i] || '';
      const label = `${ch.chapterNumber}. ${ch.title || `Chapter ${ch.chapterNumber}`}`;
      const truncated = label.length > 52 ? `${label.slice(0, 50)}…` : label;
      doc.text(truncated, margin, ty);
      doc.text(String(pg), pageW - margin, ty, { align: 'right' });
      ty += 17;
    }
  }

  // Add headers & page numbers across pages (skip cover & copyright)
  const totalPages = doc.getNumberOfPages();
  const skipStart =
    (meta.layout.includeCoverPage ? 1 : 0) + (meta.layout.includeCopyrightPage ? 1 : 0);

  for (let p = 1; p <= totalPages; p++) {
    if (p <= skipStart) continue;
    doc.setPage(p);
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...mutedColor);
    if (meta.layout.showHeaders) {
      doc.text(project.title.slice(0, 60), pageW / 2, Math.max(20, margin * 0.55), {
        align: 'center',
      });
    }
    if (meta.layout.showPageNumbers) {
      doc.text(`${p}`, pageW / 2, pageH - Math.max(18, margin * 0.45), { align: 'center' });
    }
  }

  return doc.output('blob');
}

export async function exportBookPdf(
  project: StoryProject,
  chapters: BookChapter[],
  meta: BookDocumentMeta,
  mediaMap: Map<string, string>,
  options: BookExportOptions = {},
): Promise<void> {
  const blob = await buildBookPdfBlob(project, chapters, meta, mediaMap, options);
  const suffix = options.printFriendly ? '-print' : '';
  downloadBlob(blob, sanitizeFilename(`${project.title}${suffix}`, 'pdf'));
}

export async function buildBookDocxBlob(
  project: StoryProject,
  chapters: BookChapter[],
  meta: BookDocumentMeta,
  mediaMap: Map<string, string>,
): Promise<Blob> {
  const spec = BOOK_PAGE_SIZES[meta.layout.pageSize] || BOOK_PAGE_SIZES['6x9'];
  const docxFont = mapDocxFont(meta.layout.fontFamily);
  const fontSizeHalfPt = Math.round(meta.layout.fontSizePt * 2);
  const marginTwip = Math.round(meta.layout.marginPt * 20);
  const children: Paragraph[] = [];

  const pushPageBreak = () => {
    if (children.length > 0) {
      children.push(new Paragraph({ children: [new PageBreak()] }));
    }
  };

  // Cover page
  if (meta.layout.includeCoverPage) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.TITLE,
        alignment: AlignmentType.CENTER,
        spacing: { before: 1200, after: 200 },
        children: [
          new TextRun({
            text: project.title || 'Untitled Book',
            font: docxFont,
            bold: true,
            size: 56,
          }),
        ],
      }),
    );
    if (meta.subtitle) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 360 },
          children: [
            new TextRun({ text: meta.subtitle, font: docxFont, italics: true, size: 28, color: '475569' }),
          ],
        }),
      );
    }
    const coverSrc = meta.coverMediaAssetId ? mediaMap.get(meta.coverMediaAssetId) : undefined;
    const coverInfo = coverSrc ? await normalizeImageForEmbed(coverSrc, 900) : null;
    if (coverInfo) {
      const bytes = dataUrlToUint8Array(coverInfo.dataUrl);
      if (bytes) {
        const drawW = Math.min(400, coverInfo.width);
        const drawH = Math.round(drawW / (coverInfo.width / coverInfo.height));
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 200, after: 240 },
            children: [
              new ImageRun({
                data: bytes,
                type: 'png',
                transformation: { width: drawW, height: drawH },
              }),
            ],
          }),
        );
      }
    }
    if (meta.authorName) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 600 },
          children: [
            new TextRun({ text: `by ${meta.authorName}`, font: docxFont, size: 26 }),
          ],
        }),
      );
    }
  }

  // Copyright
  if (meta.layout.includeCopyrightPage) {
    pushPageBreak();
    children.push(
      new Paragraph({
        spacing: { before: 3200, after: 140 },
        children: [
          new TextRun({
            text:
              meta.copyrightText ||
              `© ${new Date().getFullYear()} ${meta.authorName || 'Author'}. All rights reserved.`,
            font: docxFont,
            size: 18,
            color: '64748B',
          }),
        ],
      }),
    );
  }

  // Dedication
  if (meta.layout.includeDedicationPage && meta.dedication.trim()) {
    pushPageBreak();
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 2400 },
        children: [
          new TextRun({ text: meta.dedication.trim(), font: docxFont, italics: true, size: fontSizeHalfPt }),
        ],
      }),
    );
  }

  // Preface
  if (meta.layout.includePrefacePage && meta.preface.trim()) {
    pushPageBreak();
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        spacing: { after: 240 },
        children: [new TextRun({ text: 'Preface', font: docxFont, bold: true, size: 34 })],
      }),
    );
    for (const para of meta.preface.trim().split(/\n{2,}/)) {
      children.push(
        new Paragraph({
          spacing: { after: Math.round(meta.layout.paragraphSpacingPt * 20) },
          children: [new TextRun({ text: stripInlineMarkdown(para.trim()), font: docxFont, size: fontSizeHalfPt })],
        }),
      );
    }
  }

  // TOC
  if (meta.layout.showToc && chapters.length > 0) {
    pushPageBreak();
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        spacing: { after: 240 },
        children: [new TextRun({ text: 'Table of Contents', font: docxFont, bold: true, size: 34 })],
      }),
    );
    for (const ch of chapters) {
      children.push(
        new Paragraph({
          spacing: { after: 120 },
          children: [
            new TextRun({
              text: `${ch.chapterNumber}. ${ch.title || `Chapter ${ch.chapterNumber}`}`,
              font: docxFont,
              size: fontSizeHalfPt,
            }),
          ],
        }),
      );
    }
  }

  // Chapters
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    if (i === 0 || meta.layout.chapterStartNewPage) pushPageBreak();

    children.push(
      new Paragraph({
        spacing: { before: 240, after: 80 },
        children: [
          new TextRun({
            text: `CHAPTER ${ch.chapterNumber}`,
            font: docxFont,
            size: 18,
            color: '64748B',
          }),
        ],
      }),
    );
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_1,
        spacing: { after: 260 },
        children: [
          new TextRun({
            text: ch.title || `Chapter ${ch.chapterNumber}`,
            font: docxFont,
            bold: true,
            size: 36,
          }),
        ],
      }),
    );

    const rawImg = ch.mediaAssetId ? mediaMap.get(ch.mediaAssetId) : undefined;
    const imgInfo = rawImg ? await normalizeImageForEmbed(rawImg, 900) : null;
    const appendImage = () => {
      if (!imgInfo) return;
      const bytes = dataUrlToUint8Array(imgInfo.dataUrl);
      if (!bytes) return;
      const maxW = Math.min(460, Math.round((spec.widthPt - meta.layout.marginPt * 2) * 0.95));
      const drawW = Math.min(maxW, imgInfo.width);
      const drawH = Math.round(drawW / (imgInfo.width / imgInfo.height));
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 120, after: 120 },
          children: [
            new ImageRun({
              data: bytes,
              type: 'png',
              transformation: { width: drawW, height: drawH },
            }),
          ],
        }),
      );
      const cap = [ch.imageCaption.trim(), formatAttributionText(ch.imageAttribution)]
        .filter(Boolean)
        .join(' · ');
      if (cap) {
        children.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 200 },
            children: [
              new TextRun({ text: cap, font: docxFont, italics: true, size: 17, color: '64748B' }),
            ],
          }),
        );
      }
    };

    if (ch.imagePosition !== 'bottom') appendImage();

    for (const para of (ch.content || '').split(/\n{2,}/)) {
      const trimmed = para.trim();
      if (!trimmed) continue;
      const isHeading = trimmed.startsWith('## ') || trimmed.startsWith('### ');
      children.push(
        new Paragraph({
          heading: isHeading ? HeadingLevel.HEADING_2 : undefined,
          spacing: { after: Math.round(meta.layout.paragraphSpacingPt * 20) },
          children: [
            new TextRun({
              text: stripInlineMarkdown(trimmed.replace(/^#{2,3}\s+/, '').replace(/^>\s?/gm, '')),
              font: docxFont,
              bold: isHeading,
              italics: trimmed.startsWith('> '),
              size: isHeading ? fontSizeHalfPt + 4 : fontSizeHalfPt,
            }),
          ],
        }),
      );
    }

    if (ch.imagePosition === 'bottom') appendImage();
  }

  // Back matter
  if (
    meta.layout.includeBackMatter &&
    (meta.acknowledgements.trim() || meta.authorBio.trim() || meta.backCoverBlurb.trim())
  ) {
    pushPageBreak();
    const pushSection = (title: string, text: string) => {
      if (!text.trim()) return;
      children.push(
        new Paragraph({
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 240, after: 160 },
          children: [new TextRun({ text: title, font: docxFont, bold: true, size: 30 })],
        }),
      );
      for (const p of text.trim().split(/\n{2,}/)) {
        children.push(
          new Paragraph({
            spacing: { after: 160 },
            children: [new TextRun({ text: stripInlineMarkdown(p.trim()), font: docxFont, size: fontSizeHalfPt })],
          }),
        );
      }
    };
    pushSection('Acknowledgements', meta.acknowledgements);
    pushSection('About the Author', meta.authorBio);
    pushSection('Back Cover Blurb', meta.backCoverBlurb);
  }

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              width: spec.docxTwipWidth,
              height: spec.docxTwipHeight,
            },
            margin: {
              top: marginTwip,
              bottom: marginTwip,
              left: marginTwip,
              right: marginTwip,
            },
          },
        },
        headers: meta.layout.showHeaders
          ? {
              default: new Header({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new TextRun({ text: project.title, font: docxFont, size: 16, color: '94A3B8' }),
                    ],
                  }),
                ],
              }),
            }
          : undefined,
        footers: meta.layout.showPageNumbers
          ? {
              default: new Footer({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new TextRun({ children: [PageNumber.CURRENT], font: docxFont, size: 16, color: '94A3B8' }),
                    ],
                  }),
                ],
              }),
            }
          : undefined,
        children,
      },
    ],
  });

  return Packer.toBlob(doc);
}

export async function exportBookDocx(
  project: StoryProject,
  chapters: BookChapter[],
  meta: BookDocumentMeta,
  mediaMap: Map<string, string>,
): Promise<void> {
  const blob = await buildBookDocxBlob(project, chapters, meta, mediaMap);
  downloadBlob(blob, sanitizeFilename(project.title, 'docx'));
}

/**
 * Generates a standards-compliant EPUB 3 archive using JSZip (`mimetype` stored uncompressed first).
 */
export async function buildBookEpubBlob(
  project: StoryProject,
  chapters: BookChapter[],
  meta: BookDocumentMeta,
  mediaMap: Map<string, string>,
): Promise<Blob> {
  const zip = new JSZip();
  const bookUuid = `urn:uuid:storyframe-${project.id || Date.now()}`;
  const modifiedIso = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const lang = (project.language || 'en').slice(0, 2).toLowerCase() === 'en' ? 'en' : project.language || 'en';
  const cssFont =
    meta.layout.fontFamily === 'sans'
      ? 'system-ui, -apple-system, sans-serif'
      : meta.layout.fontFamily === 'mono'
        ? 'ui-monospace, monospace'
        : 'Georgia, serif';

  // Per EPUB 3 spec, mimetype MUST be uncompressed and first in the archive
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  );

  zip.file(
    'OEBPS/styles.css',
    `body { font-family: ${cssFont}; font-size: ${meta.layout.fontSizePt}pt; line-height: ${meta.layout.lineHeight}; color: #111827; margin: 1.2em; }
h1 { font-size: 1.8em; margin-top: 0.4em; margin-bottom: 0.6em; }
h2 { font-size: 1.3em; margin-top: 1.2em; }
h3 { font-size: 1.1em; margin-top: 1em; }
p { margin: 0 0 ${meta.layout.paragraphSpacingPt}pt 0; }
blockquote { margin: 1em 1.5em; font-style: italic; color: #374151; border-left: 3px solid #cbd5e1; padding-left: 0.8em; }
.eyebrow { font-size: 0.8em; letter-spacing: 0.1em; text-transform: uppercase; color: #64748b; }
.cover { text-align: center; padding-top: 2em; }
.cover img, .chapter-img { max-width: 100%; height: auto; display: block; margin: 1em auto; }
.caption { text-align: center; font-size: 0.82em; font-style: italic; color: #64748b; margin-top: 0.3em; }
.center { text-align: center; }`,
  );

  const manifestItems: string[] = [
    '<item id="styles" href="styles.css" media-type="text/css"/>',
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
  ];
  const spineItems: string[] = [];
  const navEntries: Array<{ href: string; label: string }> = [];

  const registerImage = (idPrefix: string, assetId?: string): string | null => {
    if (!assetId) return null;
    const raw = mediaMap.get(assetId);
    if (!raw || !raw.startsWith('data:image/')) return null;
    const mime = dataUrlMime(raw);
    const ext = mime === 'image/jpeg' ? 'jpg' : 'png';
    const bytes = dataUrlToUint8Array(raw);
    if (!bytes) return null;
    const filename = `images/${idPrefix}.${ext}`;
    zip.file(`OEBPS/${filename}`, bytes);
    manifestItems.push(`<item id="${escapeXml(idPrefix)}" href="${filename}" media-type="${mime}"/>`);
    return filename;
  };

  const wrapXhtml = (title: string, bodyInner: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escapeXml(lang)}" lang="${escapeXml(lang)}">
<head>
  <meta charset="utf-8"/>
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
${bodyInner}
</body>
</html>`;

  // Title page
  if (meta.layout.includeCoverPage) {
    const coverPath = registerImage('cover_img', meta.coverMediaAssetId);
    const coverBlock = `<div class="cover">
  <h1>${escapeXml(project.title || 'Untitled Book')}</h1>
  ${meta.subtitle ? `<p><em>${escapeXml(meta.subtitle)}</em></p>` : ''}
  ${coverPath ? `<img src="${coverPath}" alt="${escapeXml(project.title)}"/>` : ''}
  ${meta.coverAttribution ? `<p class="caption">${escapeXml(formatAttributionText(meta.coverAttribution))}</p>` : ''}
  ${meta.authorName ? `<p>by ${escapeXml(meta.authorName)}</p>` : ''}
</div>`;
    zip.file('OEBPS/title.xhtml', wrapXhtml(project.title || 'Title Page', coverBlock));
    manifestItems.push('<item id="title" href="title.xhtml" media-type="application/xhtml+xml"/>');
    spineItems.push('<itemref idref="title"/>');
    navEntries.push({ href: 'title.xhtml', label: 'Title Page' });
  }

  // Front matter
  if (meta.layout.includeCopyrightPage) {
    const copyright =
      meta.copyrightText ||
      `© ${new Date().getFullYear()} ${meta.authorName || 'Author'}. All rights reserved.`;
    zip.file(
      'OEBPS/copyright.xhtml',
      wrapXhtml('Copyright', `<h2>Copyright</h2>${paragraphsToXhtml(copyright)}`),
    );
    manifestItems.push('<item id="copyright" href="copyright.xhtml" media-type="application/xhtml+xml"/>');
    spineItems.push('<itemref idref="copyright"/>');
  }
  if (meta.layout.includeDedicationPage && meta.dedication.trim()) {
    zip.file(
      'OEBPS/dedication.xhtml',
      wrapXhtml('Dedication', `<div class="center"><em>${paragraphsToXhtml(meta.dedication)}</em></div>`),
    );
    manifestItems.push('<item id="dedication" href="dedication.xhtml" media-type="application/xhtml+xml"/>');
    spineItems.push('<itemref idref="dedication"/>');
    navEntries.push({ href: 'dedication.xhtml', label: 'Dedication' });
  }
  if (meta.layout.includePrefacePage && meta.preface.trim()) {
    zip.file(
      'OEBPS/preface.xhtml',
      wrapXhtml('Preface', `<h1>Preface</h1>${paragraphsToXhtml(meta.preface)}`),
    );
    manifestItems.push('<item id="preface" href="preface.xhtml" media-type="application/xhtml+xml"/>');
    spineItems.push('<itemref idref="preface"/>');
    navEntries.push({ href: 'preface.xhtml', label: 'Preface' });
  }

  // Chapters
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    const id = `ch${i + 1}`;
    const href = `${id}.xhtml`;
    const imgPath = registerImage(`img_${id}`, ch.mediaAssetId);
    const caption = [ch.imageCaption.trim(), formatAttributionText(ch.imageAttribution)]
      .filter(Boolean)
      .join(' · ');
    const imgBlock = imgPath
      ? `<img class="chapter-img" src="${imgPath}" alt="${escapeXml(ch.title || `Chapter ${ch.chapterNumber}`)}"/>${
          caption ? `<p class="caption">${escapeXml(caption)}</p>` : ''
        }`
      : '';

    const inner = `<p class="eyebrow">Chapter ${ch.chapterNumber}</p>
<h1>${escapeXml(ch.title || `Chapter ${ch.chapterNumber}`)}</h1>
${ch.imagePosition !== 'bottom' ? imgBlock : ''}
${paragraphsToXhtml(ch.content || '')}
${ch.imagePosition === 'bottom' ? imgBlock : ''}`;

    zip.file(`OEBPS/${href}`, wrapXhtml(ch.title || `Chapter ${ch.chapterNumber}`, inner));
    manifestItems.push(`<item id="${id}" href="${href}" media-type="application/xhtml+xml"/>`);
    spineItems.push(`<itemref idref="${id}"/>`);
    navEntries.push({ href, label: `${ch.chapterNumber}. ${ch.title || `Chapter ${ch.chapterNumber}`}` });
  }

  // Back matter
  if (
    meta.layout.includeBackMatter &&
    (meta.acknowledgements.trim() || meta.authorBio.trim() || meta.backCoverBlurb.trim())
  ) {
    const backInner = [
      meta.acknowledgements.trim()
        ? `<h1>Acknowledgements</h1>${paragraphsToXhtml(meta.acknowledgements)}`
        : '',
      meta.authorBio.trim() ? `<h1>About the Author</h1>${paragraphsToXhtml(meta.authorBio)}` : '',
      meta.backCoverBlurb.trim()
        ? `<h1>Back Cover Blurb</h1>${paragraphsToXhtml(meta.backCoverBlurb)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
    zip.file('OEBPS/backmatter.xhtml', wrapXhtml('Acknowledgements & Author', backInner));
    manifestItems.push('<item id="backmatter" href="backmatter.xhtml" media-type="application/xhtml+xml"/>');
    spineItems.push('<itemref idref="backmatter"/>');
    navEntries.push({ href: 'backmatter.xhtml', label: 'Back Matter' });
  }

  // EPUB 3 Navigation Document
  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(lang)}" lang="${escapeXml(lang)}">
<head>
  <meta charset="utf-8"/>
  <title>Table of Contents</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Table of Contents</h1>
    <ol>
      ${navEntries.map((n) => `<li><a href="${escapeXml(n.href)}">${escapeXml(n.label)}</a></li>`).join('\n      ')}
    </ol>
  </nav>
</body>
</html>`,
  );

  // OPF Package Document
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">${escapeXml(bookUuid)}</dc:identifier>
    <dc:title>${escapeXml(project.title || 'Untitled Book')}</dc:title>
    <dc:language>${escapeXml(lang)}</dc:language>
    ${meta.authorName ? `<dc:creator>${escapeXml(meta.authorName)}</dc:creator>` : ''}
    ${project.summary ? `<dc:description>${escapeXml(project.summary)}</dc:description>` : ''}
    <meta property="dcterms:modified">${modifiedIso}</meta>
  </metadata>
  <manifest>
    ${manifestItems.join('\n    ')}
  </manifest>
  <spine>
    ${spineItems.join('\n    ')}
  </spine>
</package>`,
  );

  return zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
}

export async function exportBookEpub(
  project: StoryProject,
  chapters: BookChapter[],
  meta: BookDocumentMeta,
  mediaMap: Map<string, string>,
): Promise<void> {
  const blob = await buildBookEpubBlob(project, chapters, meta, mediaMap);
  downloadBlob(blob, sanitizeFilename(project.title, 'epub'));
}

// Backward-compatible wrappers so any existing callers keep working seamlessly
export async function exportIllustratedBookPdf(
  project: StoryProject,
  mediaMap: Map<string, string>,
  options: BookExportOptions = {},
): Promise<void> {
  const chapters = readBookChapters(project);
  const meta = parseBookMeta(project);
  await exportBookPdf(project, chapters, meta, mediaMap, options);
}

export async function exportIllustratedBookDocx(
  project: StoryProject,
  mediaMap: Map<string, string>,
): Promise<void> {
  const chapters = readBookChapters(project);
  const meta = parseBookMeta(project);
  await exportBookDocx(project, chapters, meta, mediaMap);
}
