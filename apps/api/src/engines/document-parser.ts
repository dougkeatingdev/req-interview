import { createHash } from "node:crypto";
import type { ParsedDocumentSpan } from "@req-elicit/shared";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Layout-aware heading-contextualized chunker (TypeScript counterpart to Docling HybridChunker).
 * Preserves section heading paths, detects Markdown/CSV tables, tracks page breaks, and computes
 * SHA-256 text hashes for deduplication across duplicate legacy versions.
 */
export function parseAndChunkDocument(params: {
  docId: string;
  filename: string;
  content: string;
  maxChunkChars?: number;
}): { fileHash: string; spans: ParsedDocumentSpan[] } {
  const { docId, filename, content, maxChunkChars = 900 } = params;
  const fileHash = sha256(content);
  const lines = content.split(/\r?\n/);

  const headingStack: Array<{ level: number; text: string }> = [];
  let currentPage = 1;
  let buffer: string[] = [];
  let bufferHasTable = false;
  let bufferPages = new Set<number>([1]);
  const spans: ParsedDocumentSpan[] = [];
  const seenTextHashes = new Set<string>();

  const flush = () => {
    const rawText = buffer.join("\n").trim();
    if (!rawText) {
      buffer = [];
      bufferHasTable = false;
      bufferPages = new Set([currentPage]);
      return;
    }
    const headings = headingStack.map((h) => h.text);
    const prefix = headings.length > 0 ? `${headings.join(" > ")}\n` : "";
    const contextualizedText = `${prefix}${rawText}`;
    const textHash = sha256(contextualizedText).slice(0, 16);

    if (!seenTextHashes.has(textHash)) {
      seenTextHashes.add(textHash);
      const ordinal = spans.length;
      spans.push({
        span_id: `${docId}:SPAN-${String(ordinal).padStart(4, "0")}`,
        doc_id: docId,
        filename,
        file_hash: fileHash,
        ordinal,
        headings,
        page_numbers: [...bufferPages].sort((a, b) => a - b),
        bounding_boxes: [],
        contains_table: bufferHasTable,
        raw_text: rawText,
        contextualized_text: contextualizedText,
        text_hash: textHash,
      });
    }

    buffer = [];
    bufferHasTable = false;
    bufferPages = new Set([currentPage]);
  };

  for (const line of lines) {
    // Page marker support (e.g. "--- Page 2 ---" or form feed)
    const pageMatch = line.match(/^(?:---\s*page\s+(\d+)\s*---|\f)/i);
    if (pageMatch) {
      currentPage = pageMatch[1] ? Number(pageMatch[1]) : currentPage + 1;
      bufferPages.add(currentPage);
      continue;
    }

    // Markdown heading detection
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flush();
      const level = headingMatch[1]!.length;
      const text = headingMatch[2]!.trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text });
      continue;
    }

    // Table detection (Markdown pipes or tab-separated)
    if (line.includes("|") && line.trim().startsWith("|")) {
      bufferHasTable = true;
    }

    buffer.push(line);
    bufferPages.add(currentPage);

    const currentLen = buffer.join("\n").length;
    if (currentLen >= maxChunkChars && line.trim() === "") {
      flush();
    }
  }
  flush();

  return { fileHash, spans };
}
