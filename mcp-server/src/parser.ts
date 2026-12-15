import fs from "node:fs";
import path from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { extractText } from "unpdf";
import type { DocDriftConfig, DocLine, ParsedDoc } from "./types.js";

const SUPPORTED_EXTENSIONS = new Set([".md", ".mdx", ".txt", ".docx", ".pdf", ".html", ".htm"]);

const DEFAULT_IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  ".docdrift",
  "dist",
  "build",
  ".next",
  "coverage",
  ".venv",
  "venv",
]);

/**
 * Default source-of-truth authority order (lower index = higher authority).
 * Users can override via `.docdrift.json` in the docs root.
 */
const DEFAULT_AUTHORITY_PATTERNS: Array<{ pattern: RegExp; rank: number }> = [
  { pattern: /(^|[/\\_-])(pricing|price|plans?)([/\\._-]|$)/i, rank: 10 },
  { pattern: /(^|[/\\_-])(terms|tos|legal|msa|dpa|contract|sla|policy)([/\\._-]|$)/i, rank: 20 },
  { pattern: /(^|[/\\_-])(prd|spec|rfc|architecture)([/\\._-]|$)/i, rank: 30 },
  { pattern: /(^|[/\\_-])(docs?|guide|manual|help|reference|readme)([/\\._-]|$)/i, rank: 40 },
  { pattern: /(^|[/\\_-])(faq|kb|support)([/\\._-]|$)/i, rank: 50 },
  { pattern: /(^|[/\\_-])(onboarding|welcome|email|drip|lifecycle)([/\\._-]|$)/i, rank: 60 },
  { pattern: /(^|[/\\_-])(sales|deck|pitch|marketing|blog|announcement|release)([/\\._-]|$)/i, rank: 70 },
];

export function loadConfig(rootPath: string): DocDriftConfig {
  const configPath = path.join(rootPath, ".docdrift.json");
  if (!fs.existsSync(configPath)) return {};
  try {
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as DocDriftConfig;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function computeAuthorityRank(relPath: string, config: DocDriftConfig): number {
  const normalized = relPath.replace(/\\/g, "/").toLowerCase();
  if (config.authorityOrder && config.authorityOrder.length > 0) {
    for (let i = 0; i < config.authorityOrder.length; i++) {
      const rule = config.authorityOrder[i].toLowerCase().replace(/\\/g, "/");
      if (normalized === rule || normalized.endsWith(`/${rule}`) || normalized.includes(rule)) {
        return i + 1;
      }
    }
  }
  for (const entry of DEFAULT_AUTHORITY_PATTERNS) {
    if (entry.pattern.test(normalized)) {
      return entry.rank;
    }
  }
  return 55;
}

export function discoverFiles(rootPath: string, config: DocDriftConfig): string[] {
  const results: string[] = [];
  const ignorePatterns = (config.ignorePatterns ?? []).map((p) => p.toLowerCase());

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".") continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORE_DIRS.has(entry.name)) continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!SUPPORTED_EXTENSIONS.has(ext)) continue;
        const rel = path.relative(rootPath, fullPath).replace(/\\/g, "/");
        if (ignorePatterns.some((pat) => rel.toLowerCase().includes(pat))) continue;
        results.push(fullPath);
      }
    }
  }

  const stat = fs.statSync(rootPath);
  if (stat.isFile()) {
    return [rootPath];
  }
  walk(rootPath);
  results.sort();
  return results;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function parseMarkdownOrText(content: string): DocLine[] {
  const rawLines = content.split(/\r?\n/);
  const lines: DocLine[] = [];
  const headingStack: Array<{ level: number; title: string }> = [];
  let inFrontmatter = false;
  let inCodeFence = false;

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();

    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---") inFrontmatter = false;
      continue;
    }

    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    const headingMatch = /^(#{1,4})\s+(.+?)\s*#*$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, title });
      lines.push({
        line: i + 1,
        section: headingStack.map((h) => h.title).join(" > "),
        text: title,
      });
      continue;
    }

    if (trimmed.length === 0) continue;
    // Skip markdown table separator rows like | :--- | :---: |
    if (/^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) continue;

    lines.push({
      line: i + 1,
      section: headingStack.map((h) => h.title).join(" > "),
      text: trimmed,
    });
  }

  return lines;
}

function parseHtml(content: string): DocLine[] {
  const withoutScripts = content
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");

  const blocks = withoutScripts
    .replace(/<\/(p|div|li|tr|h1|h2|h3|h4|section|article|br)>/gi, "\n")
    .split(/\r?\n/);

  const lines: DocLine[] = [];
  let currentSection = "";

  for (let i = 0; i < blocks.length; i++) {
    const raw = blocks[i];
    const headingMatch = /<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(raw);
    const cleaned = decodeXmlEntities(raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
    if (!cleaned) continue;
    if (headingMatch) {
      currentSection = cleaned;
    }
    lines.push({
      line: i + 1,
      section: currentSection,
      text: cleaned,
    });
  }

  return lines;
}

export function parseDocxBuffer(buffer: Buffer): DocLine[] {
  const files = unzipSync(new Uint8Array(buffer));
  const docXmlBytes = files["word/document.xml"];
  if (!docXmlBytes) return [];

  const xml = strFromU8(docXmlBytes);
  const paragraphs = xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
  const lines: DocLine[] = [];
  let currentSection = "";

  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    const isHeading = /<w:pStyle\s+w:val="Heading[1-4]"/i.test(p);
    const textRuns = [...p.matchAll(/<w:t(?:\s+[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) =>
      decodeXmlEntities(m[1]),
    );
    const text = textRuns.join("").replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (isHeading) {
      currentSection = text;
    }
    lines.push({
      line: i + 1, // Paragraph index for DOCX
      section: currentSection,
      text,
    });
  }

  return lines;
}

export async function parsePdfBuffer(buffer: Buffer): Promise<DocLine[]> {
  const { text: pages } = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pageList = Array.isArray(pages) ? pages : [String(pages ?? "")];
  const lines: DocLine[] = [];
  let lineNum = 1;

  for (let p = 0; p < pageList.length; p++) {
    const pageText = pageList[p] ?? "";
    const pageSection = `Page ${p + 1}`;
    const rawLines = pageText
      .split(/\r?\n|(?<=[.!?])\s+(?=[A-Z$0-9])/)
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter((s) => s.length > 0);

    for (const text of rawLines) {
      lines.push({
        line: lineNum++,
        section: pageSection,
        text,
      });
    }
  }

  return lines;
}

export async function parseDocument(
  rootPath: string,
  absolutePath: string,
  config: DocDriftConfig,
): Promise<ParsedDoc> {
  const stat = fs.statSync(absolutePath);
  const relPath =
    path.resolve(rootPath) === path.resolve(absolutePath)
      ? path.basename(absolutePath)
      : path.relative(rootPath, absolutePath).replace(/\\/g, "/");
  const ext = path.extname(absolutePath).toLowerCase();

  let lines: DocLine[];
  if (ext === ".docx") {
    const buf = fs.readFileSync(absolutePath);
    lines = parseDocxBuffer(buf);
  } else if (ext === ".pdf") {
    const buf = fs.readFileSync(absolutePath);
    lines = await parsePdfBuffer(buf);
  } else if (ext === ".html" || ext === ".htm") {
    lines = parseHtml(fs.readFileSync(absolutePath, "utf8"));
  } else {
    lines = parseMarkdownOrText(fs.readFileSync(absolutePath, "utf8"));
  }

  return {
    filePath: relPath,
    absolutePath,
    extension: ext,
    mtimeMs: stat.mtimeMs,
    sizeBytes: stat.size,
    authorityRank: computeAuthorityRank(relPath, config),
    lines,
  };
}
