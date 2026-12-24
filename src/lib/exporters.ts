import type { StoryProject } from '../types/storyframe';

export function sanitizeFilename(title: string, ext: string): string {
  const base = (title || 'storyframe-project')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
  return `${base || 'storyframe-project'}.${ext}`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportStoryAsTxt(project: StoryProject): void {
  const sections = [
    project.title,
    '='.repeat(Math.min(project.title.length, 60)),
    '',
    project.summary ? `Summary:\n${project.summary}\n` : '',
    project.characters?.length
      ? `Characters:\n${project.characters.map((c) => `- ${c.name} (${c.role}): ${c.visualDescription}`).join('\n')}\n`
      : '',
    project.storyBody || '',
    '',
    project.scenes?.length
      ? `Scene Breakdown:\n${project.scenes
          .map(
            (s) =>
              `Scene ${s.sceneNumber}: ${s.title}\nLocation: ${s.location} | Camera: ${s.cameraAngle}\nNarration: ${s.narration}\nDialogue: ${s.dialogue}\n`,
          )
          .join('\n')}`
      : '',
  ]
    .filter((v) => v !== undefined)
    .join('\n');

  downloadBlob(new Blob([sections], { type: 'text/plain;charset=utf-8' }), sanitizeFilename(project.title, 'txt'));
}

export async function exportStoryAsPdf(project: StoryProject): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const margin = 52;
  const maxWidth = doc.internal.pageSize.getWidth() - margin * 2;
  let y = 60;

  const addWrapped = (text: string, fontSize: number, bold = false, spacing = 14) => {
    if (!text.trim()) return;
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(fontSize);
    const lines = doc.splitTextToSize(text, maxWidth) as string[];
    for (const line of lines) {
      if (y > doc.internal.pageSize.getHeight() - 60) {
        doc.addPage();
        y = 56;
      }
      doc.text(line, margin, y);
      y += fontSize * 1.4;
    }
    y += spacing;
  };

  addWrapped(project.title, 20, true, 10);
  addWrapped(
    [project.style, project.tone, project.audience, project.language].filter(Boolean).join(' · '),
    10,
    false,
    18,
  );

  if (project.summary) {
    addWrapped('Summary', 13, true, 6);
    addWrapped(project.summary, 11, false, 16);
  }

  if (project.storyBody) {
    addWrapped('Story', 13, true, 6);
    addWrapped(project.storyBody, 11, false, 16);
  }

  if (project.scenes?.length) {
    addWrapped('Scene Breakdown', 13, true, 8);
    for (const s of project.scenes) {
      addWrapped(`Scene ${s.sceneNumber}: ${s.title}`, 11, true, 4);
      addWrapped(`Narration: ${s.narration || s.description}`, 10, false, 10);
    }
  }

  doc.save(sanitizeFilename(project.title, 'pdf'));
}

export async function exportStoryAsDocx(project: StoryProject): Promise<void> {
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import('docx');
  const children: InstanceType<typeof Paragraph>[] = [
    new Paragraph({
      text: project.title,
      heading: HeadingLevel.HEADING_1,
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: [project.style, project.tone, project.audience, project.language].filter(Boolean).join(' · '),
          italics: true,
        }),
      ],
    }),
  ];

  if (project.summary) {
    children.push(new Paragraph({ text: 'Summary', heading: HeadingLevel.HEADING_2 }));
    children.push(new Paragraph(project.summary));
  }

  if (project.storyBody) {
    children.push(new Paragraph({ text: 'Story', heading: HeadingLevel.HEADING_2 }));
    for (const para of project.storyBody.split(/\n{2,}/)) {
      if (para.trim()) children.push(new Paragraph(para.trim()));
    }
  }

  if (project.scenes?.length) {
    children.push(new Paragraph({ text: 'Scene Breakdown', heading: HeadingLevel.HEADING_2 }));
    for (const s of project.scenes) {
      children.push(new Paragraph({ text: `Scene ${s.sceneNumber}: ${s.title}`, heading: HeadingLevel.HEADING_3 }));
      if (s.narration) children.push(new Paragraph(`Narration: ${s.narration}`));
      if (s.dialogue) children.push(new Paragraph(`Dialogue: ${s.dialogue}`));
    }
  }

  const docxDoc = new Document({ sections: [{ children }] });
  const blob = await Packer.toBlob(docxDoc);
  downloadBlob(blob, sanitizeFilename(project.title, 'docx'));
}
