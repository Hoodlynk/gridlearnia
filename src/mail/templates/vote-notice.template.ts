import { emailButton, emailLayout, EMAIL_COLORS } from './layout';
import { RenderedEmail } from './verify-email.template';

export interface VoteNoticeInput {
  firstName: string | null;
  schoolName: string;
  /** The news post this email carries: "Voting is open: Student council 2027". */
  title: string;
  body: string;
  actionLabel: string;
  link: string;
}

/** A vote opening, or its results, for a parent or member of staff on the voter list. */
export function voteNoticeTemplate(input: VoteNoticeInput): RenderedEmail {
  const c = EMAIL_COLORS;
  const greeting = input.firstName ? `Hi ${input.firstName},` : 'Hello,';
  const paragraphs = input.body
    .split(/\n{2,}/)
    .map(
      (p) =>
        `<p style="margin:0 0 12px;font-size:15px;line-height:24px;color:${c.secondary};">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`,
    )
    .join('');

  const content = `
    <p style="margin:0 0 6px;font-size:13px;line-height:20px;color:${c.muted};">${escapeHtml(input.schoolName)}</p>
    <h1 style="margin:0 0 16px;font-size:22px;line-height:30px;font-weight:600;color:${c.charcoal};">
      ${escapeHtml(input.title)}
    </h1>
    <p style="margin:0 0 12px;font-size:15px;line-height:24px;color:${c.secondary};">${escapeHtml(greeting)}</p>
    ${paragraphs}
    ${emailButton(input.actionLabel, input.link)}`;

  return {
    subject: `${input.title} · ${input.schoolName}`,
    text: `${greeting}\n\n${input.body}\n\n${input.actionLabel}: ${input.link}`,
    html: emailLayout({ previewText: input.title, content }),
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
