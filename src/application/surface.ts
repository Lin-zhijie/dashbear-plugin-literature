const commands: Record<string, string> = {
  get_guidance: "guide",
  corpus: "library list",
  verify_pdf: "verify",
};
export function cliText(text: string) {
  return text
    .replace(
      /literature_get_guidance\(category="bootstrap"\)/g,
      "dashbear-literature guide bootstrap --json",
    )
    .replace(
      /literature_get_guidance\(category="([^"]+)"\)/g,
      "dashbear-literature guide $1",
    )
    .replace(
      /literature_corpus\([^)]*\)/g,
      "dashbear-literature library list --root <工作目录>",
    )
    .replace(
      /literature_get_guidance\(entryId="([^"]+)"\)/g,
      "dashbear-literature guide entry $1",
    )
    .replace(
      /literature_audit\((dedupe|validate)\)/g,
      "dashbear-literature audit $1",
    )
    .replace(
      /literature_citations\([^)]*\)/g,
      "dashbear-literature citations --input seeds.json --direction both",
    )
    .replace(
      /literature_resolve\(doi=\.\.\.\)/g,
      "dashbear-literature resolve --doi DOI",
    )
    .replace(
      /literature_normalize\(source="generic"\)/g,
      "dashbear-literature normalize --input items.json",
    )
    .replace(
      /literature_(get_guidance|corpus|verify_pdf|search|citations|resolve|normalize|audit|download|export)\b/g,
      (_, id: string) => "dashbear-literature " + (commands[id] ?? id),
    );
}
export function guideForCli<T>(value: T): T {
  // Only render guide text, never translate stable IDs, task filters or research data.
  return JSON.parse(
    JSON.stringify(value, (key, v) => {
      if (key === "instructions" && Array.isArray(v)) return v.map(cliText);
      if (key === "philosophy" && typeof v === "string")
        return (
          "本机用 dashbear-literature guide bootstrap --json 启动，按需用 dashbear-literature guide entry ID。参数见 dashbear-literature schema 命令名。\n\n" +
          cliText(v)
        );
      return typeof v === "string" &&
        ["content", "summary", "hint", "description", "body"].includes(key)
        ? cliText(v)
        : v;
    }),
  );
}
