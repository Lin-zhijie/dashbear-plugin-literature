import type { LiteratureCorpusEntry } from "../domain/literature-corpus.js";

// Match the ingest decision. Broken external references need relocation, not a second download.
export function isPendingDownload(paper: LiteratureCorpusEntry) {
  return !paper.files.pdf && !paper.reference;
}

export function downloadProgress(entries: readonly LiteratureCorpusEntry[]) {
  let withPdf = 0, pendingDownloads = 0;
  for (const paper of entries) {
    if (paper.files.pdf) withPdf++;
    else if (isPendingDownload(paper)) pendingDownloads++;
  }
  return {
    total: entries.length,
    withPdf,
    externalReferences: entries.length - withPdf - pendingDownloads,
    pendingDownloads,
  };
}
