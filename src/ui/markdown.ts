// Compatibility exports for consumers of the plugin's public UI entry.
import { renderMarkdownWithToc } from "@dashbear/document-kit/markdown";
export { renderMarkdown as renderMarkdownHtml, escapeHtml, type TocHeading as MarkdownTocItem } from "@dashbear/document-kit/markdown";
export function extractMarkdownToc(source: string) {
  return renderMarkdownWithToc(source).toc;
}
