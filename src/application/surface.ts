import { cliPrefix } from "../cli/prefix.js";
const commands: Record<string, string> = {
  corpus: "library list",
  verify_pdf: "verify",
};
export function cliText(text: string) {
  return text
    .replace(
      /literature_get_guidance\(category="bootstrap"\)/g,
      cliPrefix + " guide bootstrap --json",
    )
    .replace(
      /literature_get_guidance\(category="([^"]+)"\)/g,
      cliPrefix + " guide $1",
    )
    .replace(
      /literature_corpus\([^)]*\)/g,
      cliPrefix + " library list --root <工作目录>",
    )
    .replace(
      /literature_get_guidance\(entryId="([^"]+)"\)/g,
      cliPrefix + " guide entry $1",
    )
    .replace(
      /literature_audit\((dedupe|validate)\)/g,
      cliPrefix + " audit $1",
    )
    .replace(
      /literature_citations\([^)]*\)/g,
      cliPrefix + " citations --input seeds.json --direction both",
    )
    .replace(
      /literature_resolve\(doi=\.\.\.\)/g,
      cliPrefix + " resolve --doi DOI",
    )
    .replace(
      /literature_normalize\(source="generic"\)/g,
      cliPrefix + " normalize --input items.json",
    )
    .replace(
      /literature_(corpus|verify_pdf|search|citations|resolve|normalize|audit|download|export)\b/g,
      (_, id: string) => cliPrefix + " " + (commands[id] ?? id),
    );
}
export function guideForCli<T>(value: T): T {
  // Only render guide text, never translate stable IDs, task filters or research data.
  return JSON.parse(
    JSON.stringify(value, (key, v) => {
      if (key === "instructions" && Array.isArray(v)) return v.map(cliText);
      if (key === "philosophy" && typeof v === "string") return cliText(v);
      return typeof v === "string" &&
        ["content", "summary", "hint", "description", "body"].includes(key)
        ? cliText(v)
        : v;
    }),
  );
}
