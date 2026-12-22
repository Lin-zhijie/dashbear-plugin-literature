/** PDF 的字符码只在当前字体内有效。先索引字体及资源，再按内容流 Tf 指令解码。 */
type CMap = Map<string, string>;
const utf16be = (hex: string) => Buffer.from(hex, "hex").swap16().toString("utf16le");

function parseCMap(text: string): CMap {
  const map: CMap = new Map();
  // bfrange 既允许起始字符，也允许逐个列出映射。限制展开数以免畸形范围耗尽内存。
  let remaining = 65536;
  for (const block of text.matchAll(/beginbf(char|range)\b([\s\S]*?)endbf\1/g)) {
    const re = block[1] === "char" ? /<([\da-f]+)>\s*<([\da-f]+)>/gi
      : /<([\da-f]+)>\s*<([\da-f]+)>\s*(<[\da-f]+>|\[[^\]]*\])/gi;
    for (const m of block[2]!.matchAll(re)) {
      const start = parseInt(m[1]!, 16);
      const end = m[3] ? parseInt(m[2]!, 16) : start;
      const list = m[3]?.startsWith("[") ? m[3].match(/[\da-f]+/gi) ?? [] : null;
      const base = m[3]?.slice(1,-1) ?? m[2]!;
      if (m[1]!.length > 8 || (!list && base.length > 128)) continue;
      for (let i = 0; i <= end - start; i++) {
        if (--remaining < 0) return map;
        const hex = list ? list[i] : (BigInt("0x" + base) + BigInt(i)).toString(16).padStart(base.length, "0");
        if (!hex || hex.length % 4) continue;
        map.set((start + i).toString(16).padStart(m[1]!.length, "0"), utf16be(hex));
      }
    }
  }
  return map;
}

export function fontDecoder(pdf: string, decode: (bytes: Buffer, header: string) => Buffer | null) {
  const objects = new Map<number, string>(), maps = new Map<number, CMap>();
  // 只展开被字体引用的流，避免重复解压图片和全部正文。
  const cmapIds = new Set([...pdf.matchAll(/\/ToUnicode\s+(\d+)\s+\d+\s+R/g)].map(m => Number(m[1])));
  const owners = new Map<number, string>();
  const watermarks = new Set<number>();
  for (const m of pdf.matchAll(/(\d+)\s+\d+\s+obj\b([\s\S]*?)endobj/g)) {
    const id = Number(m[1]), body = m[2]!;
    const start = /\bstream(?:\r\n?|\n)/.exec(body);
    const header = start ? body.slice(0, start.index) : body;
    objects.set(id, header);
    for (const ref of header.matchAll(/\/(?:ArXivWatermark|arXivStAmP)\s+(\d+)\s+\d+\s+R/gi))
      watermarks.add(Number(ref[1]));
    const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(header);
    for (const ref of contents?.[1]?.matchAll(/(\d+)\s+\d+\s+R/g) ?? []) owners.set(Number(ref[1]), header);
    if (!start || !cmapIds.has(id) || /\/(?:Length1|Subtype\s*\/Image|Type\s*\/XRef)\b/.test(header)) continue;
    const raw = body.slice(start.index + start[0].length, body.lastIndexOf("endstream"));
    if (raw.length > 2_000_000) continue;
    const text = decode(Buffer.from(raw, "latin1"), header)?.toString("latin1");
    if (text && /beginbf(char|range)/.test(text)) maps.set(id, parseCMap(text));
  }
  // 按页树顺序记录出处，支持数组形式的 Contents。0 留给文档级元数据或无法定位的对象。
  const pages = new Map<number, number>(), seen = new Set<number>();
  let page = 0;
  function visit(id: number, depth: number) {
    if (seen.has(id) || depth > 32) return;
    seen.add(id);
    const header = objects.get(id) ?? "";
    const kids = /\/Kids\s*\[([^\]]*)\]/.exec(header)?.[1];
    if (kids) {
      for (const m of kids.matchAll(/(\d+)\s+\d+\s+R/g)) visit(Number(m[1]), depth + 1);
    } else if (/\/Type\s*\/Page\b/.test(header)) {
      page++;
      const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(header)?.[1];
      for (const m of contents?.matchAll(/(\d+)\s+\d+\s+R/g) ?? []) pages.set(Number(m[1]), page);
    }
  }
  const root = [...pdf.matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g)].at(-1);
  const tree = /\/Pages\s+(\d+)\s+\d+\s+R/.exec(objects.get(Number(root?.[1])) ?? "");
  if (tree) visit(Number(tree[1]), 0);
  if (!page) for (const id of objects.keys()) if (/\/Type\s*\/Page\b/.test(objects.get(id)!)) visit(id, 0);
  const fonts = new Map<number, CMap>();
  for (const [id, header] of objects) {
    const ref = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(header);
    const map = ref && maps.get(Number(ref[1]));
    if (map) fonts.set(id, map);
  }
  function resources(header: string) {
    for (const key of ["Resources", "Font"]) {
      const ref = new RegExp("/" + key + "\\s+(\\d+)\\s+\\d+\\s+R").exec(header);
      if (ref) header = objects.get(Number(ref[1])) ?? header;
    }
    const names = new Map<string, CMap>();
    for (const m of header.matchAll(/\/([^\s/<>]+)\s+(\d+)\s+\d+\s+R/g)) {
      const map = fonts.get(Number(m[2]));
      if (map) names.set(m[1]!, map);
    }
    return names;
  }
  return {
    watermarks, pages,
    forStream(id: number | null, header: string) {
      const names = resources(owners.get(id ?? -1) ?? header);
      return (font: string, hex: string) => {
        const map = names.get(font) ?? (!names.size && maps.size === 1 ? maps.values().next().value : undefined);
        if (!map?.size) return null;
        const code = hex.replace(/\s/g, "").toLowerCase();
        const width = map.keys().next().value!.length;
        let out = "", hits = 0;
        for (let i = 0; i < code.length; i += width) {
          const glyph = map.get(code.slice(i, i + width));
          if (glyph) hits++;
          out += glyph ?? "�";
        }
        return hits ? out : null;
      };
    },
  };
}
