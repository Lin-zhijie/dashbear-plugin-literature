export interface MarkdownTocItem {
  id: string;
  level: number;
  text: string;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function headingId(text: string, counts: Map<string, number>): string {
  const base = text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-") || "section";
  const seen = counts.get(base) ?? 0;
  counts.set(base, seen + 1);
  return seen === 0 ? `md-${base}` : `md-${base}-${seen}`;
}

function renderInline(raw: string): string {
  let text = escapeHtml(raw);
  // inline code first
  const codes: string[] = [];
  text = text.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codes.length;
    codes.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  // links
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) => {
    const safeHref = href.replaceAll("&amp;", "&");
    if (/^https?:\/\//i.test(safeHref)) {
      return `<a href="${escapeHtml(safeHref)}" data-ext-url="${escapeHtml(safeHref)}" rel="noreferrer">${label}</a>`;
    }
    return `<a href="${escapeHtml(safeHref)}" data-rel-link="${escapeHtml(safeHref)}">${label}</a>`;
  });
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codes[Number(idx)] ?? "");
  return text;
}

export function extractMarkdownToc(source: string): MarkdownTocItem[] {
  const lines = String(source ?? "").replaceAll("\r\n", "\n").split("\n");
  const counts = new Map<string, number>();
  const items: MarkdownTocItem[] = [];
  let inFence = false;
  for (const line of lines) {
    if (line.trimStart().startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{1,4})\s+(.+)$/.exec(line);
    if (!match?.[1] || !match[2]) continue;
    items.push({
      id: headingId(match[2], counts),
      level: match[1].length,
      text: match[2].replace(/`([^`]+)`/g, "$1").replace(/[*_~]/g, "").trim(),
    });
  }
  return items;
}

export function renderMarkdownHtml(source: string): string {
  const lines = String(source ?? "").replaceAll("\r\n", "\n").split("\n");
  const counts = new Map<string, number>();
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = escapeHtml(trimmed.slice(3).trim());
      const buf: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        buf.push(escapeHtml(lines[i] ?? ""));
        i += 1;
      }
      i += 1;
      out.push(`<pre><code class="lang-${lang}">${buf.join("\n")}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading?.[1] && heading[2]) {
      const level = heading[1].length;
      const id = headingId(heading[2], counts);
      out.push(`<h${level} id="${id}">${renderInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const buf: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        buf.push(renderInline((lines[i] ?? "").trim().replace(/^>\s?/, "")));
        i += 1;
      }
      out.push(`<blockquote><p>${buf.join("<br />")}</p></blockquote>`);
      continue;
    }

    // Table
    if (trimmed.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1] ?? "")) {
      const splitRow = (row: string) =>
        row.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map(c => c.replaceAll("\\|", "|").trim());
      const headers = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").trim().includes("|")) {
        rows.push(splitRow(lines[i] ?? ""));
        i += 1;
      }
      const headHtml = headers.map(h => `<th>${renderInline(h)}</th>`).join("");
      const bodyHtml = rows.map(r => `<tr>${r.map(c => `<td>${renderInline(c)}</td>`).join("")}</tr>`).join("");
      out.push(`<table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? "")) {
        items.push(`<li>${renderInline((lines[i] ?? "").replace(/^\s*[-*+]\s+/, ""))}</li>`);
        i += 1;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? "")) {
        items.push(`<li>${renderInline((lines[i] ?? "").replace(/^\s*\d+\.\s+/, ""))}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph
    const para: string[] = [];
    while (
      i < lines.length
      && (lines[i] ?? "").trim().length > 0
      && !/^(#{1,6}\s|```|>|\s*[-*+]\s|\s*\d+\.\s|---+$)/.test(lines[i] ?? "")
    ) {
      para.push(renderInline((lines[i] ?? "").trim()));
      i += 1;
    }
    out.push(`<p>${para.join(" ")}</p>`);
  }

  return out.join("\n");
}
