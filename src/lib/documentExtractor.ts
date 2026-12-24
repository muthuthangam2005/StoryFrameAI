import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import mammoth from 'mammoth';
import { apiRequest } from './apiClient';
import { DOCUMENT_MAX_FILE_BYTES, OCR_MAX_FILE_BYTES } from '../../shared/studioLimits';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export interface ExtractionResult {
  text: string;
  sourceKind: 'txt' | 'pdf' | 'docx' | 'image-ocr';
  pageCount?: number;
}

export function detectImageMagicBytes(
  bytes: Uint8Array,
): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export async function extractDocumentContent(file: File): Promise<ExtractionResult> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  const type = file.type.toLowerCase();
  const isImage = ['png', 'jpg', 'jpeg', 'webp'].includes(ext) || type.startsWith('image/');

  if (isImage && file.size > OCR_MAX_FILE_BYTES) {
    throw new Error('OCR image exceeds the 8 MB upload limit.');
  }
  if (!isImage && file.size > DOCUMENT_MAX_FILE_BYTES) {
    throw new Error('Document exceeds the 10 MB upload limit.');
  }

  // Plain text / Markdown
  if (ext === 'txt' || ext === 'md' || type === 'text/plain') {
    const text = (await file.text()).trim();
    if (!text) throw new Error('The uploaded text file is empty.');
    return { text, sourceKind: 'txt' };
  }

  // PDF via PDF.js
  if (ext === 'pdf' || type === 'application/pdf') {
    const arrayBuffer = await file.arrayBuffer();
    const magic = new TextDecoder().decode(new Uint8Array(arrayBuffer.slice(0, 4)));
    if (!magic.startsWith('%PDF')) {
      throw new Error('The file does not appear to be a valid PDF document.');
    }
    const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const pages: string[] = [];
    const maxPages = Math.min(pdf.numPages, 60);
    for (let i = 1; i <= maxPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const line = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (line) pages.push(line);
    }
    const text = pages.join('\n\n').trim();
    if (!text) {
      throw new Error('No selectable text was found in this PDF. Try uploading a page image for OCR.');
    }
    return { text, sourceKind: 'pdf', pageCount: pdf.numPages };
  }

  // DOCX via Mammoth
  if (
    ext === 'docx' ||
    type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer.slice(0, 2));
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      throw new Error('Invalid DOCX archive signature.');
    }
    const res = await mammoth.extractRawText({ arrayBuffer });
    const text = res.value.trim();
    if (!text) throw new Error('No text could be extracted from this Word document.');
    return { text, sourceKind: 'docx' };
  }

  // Image OCR via Server Gemini Vision (strict binary signature verification)
  if (isImage) {
    const headerBytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const detectedMime = detectImageMagicBytes(headerBytes);
    if (!detectedMime) {
      throw new Error('The uploaded file does not match a valid PNG, JPEG, or WebP image signature.');
    }
    const expectedMime =
      type === 'image/png' || ext === 'png'
        ? 'image/png'
        : type === 'image/webp' || ext === 'webp'
          ? 'image/webp'
          : type === 'image/jpeg' || type === 'image/jpg' || ext === 'jpg' || ext === 'jpeg'
            ? 'image/jpeg'
            : null;
    if (expectedMime && expectedMime !== detectedMime) {
      throw new Error(`Image file extension/type (${expectedMime}) does not match file signature (${detectedMime}).`);
    }

    const base64Data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.readAsDataURL(file);
    });

    const res = await apiRequest<{ text: string }>('/api/ai/ocr', {
      method: 'POST',
      body: { base64Data, mimeType: detectedMime },
    });
    return { text: res.text, sourceKind: 'image-ocr' };
  }

  throw new Error('Unsupported file type. Upload PDF, DOCX, TXT, PNG, JPEG, or WebP.');
}
