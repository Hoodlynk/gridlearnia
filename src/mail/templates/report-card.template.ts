import { emailLayout, EMAIL_COLORS } from './layout';
import { RenderedEmail } from './verify-email.template';

/** A student's report card for a guardian, with the PDF attached by the caller. */
export function reportCardTemplate(input: {
  guardianName: string | null;
  studentName: string;
  schoolName: string;
  seriesName: string;
}): RenderedEmail {
  const c = EMAIL_COLORS;
  const greeting = input.guardianName ? `Dear ${input.guardianName},` : 'Dear parent or guardian,';
  const body = `${input.studentName}'s report card for ${input.seriesName} is attached as a PDF.`;
  const closing = `If you have questions about it, please contact ${input.schoolName}.`;

  const content = `
    <h1 style="margin:0 0 16px;font-size:22px;line-height:30px;font-weight:600;color:${c.charcoal};">
      ${escapeHtml(input.studentName)}'s report card
    </h1>
    <p style="margin:0 0 8px;font-size:15px;line-height:24px;color:${c.secondary};">
      ${escapeHtml(greeting)}
    </p>
    <p style="margin:0 0 8px;font-size:15px;line-height:24px;color:${c.secondary};">
      ${escapeHtml(body)}
    </p>
    <p style="margin:16px 0 0;font-size:13px;line-height:20px;color:${c.muted};">
      ${escapeHtml(closing)}
    </p>`;

  return {
    subject: `${input.studentName}: report card for ${input.seriesName} (${input.schoolName})`,
    text: `${greeting}\n\n${body}\n\n${closing}`,
    html: emailLayout({ previewText: body, content }),
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
