/**
 * richTextMarkup.ts
 *
 * RichText interprets markup, but structure titles, atom names and script text come from files and
 * users. Escape them on the way in, and strip markup again for the plain accessible text.
 */

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Plain text of RichText markup built with {@link escapeHtml}. */
export function toPlainText(markup: string): string {
  return markup
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
