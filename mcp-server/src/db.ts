import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";
import { detectContradictions, type StoredFactRow } from "./detector.js";
import { extractFactsFromDoc } from "./extractor.js";
import { discoverFiles, loadConfig, parseDocument } from "./parser.js";
import type {
  Contradiction,
  FactCategory,
  FactSearchHit,
  PassageHit,
  ScanSummary,
  Severity,
} from "./types.js";

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .replace(/[^\p{L}\p{N}_$%. -]/gu, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" ");
}

function resolveDbPath(rootPath: string): string {
  const localDir = path.join(rootPath, ".docdrift");
  try {
    fs.mkdirSync(localDir, { recursive: true });
    return path.join(localDir, "index.db");
  } catch {
    const hash = crypto.createHash("sha1").update(path.resolve(rootPath)).digest("hex").slice(0, 12);
    const tmpDir = path.join(os.tmpdir(), "docdrift", hash);
    fs.mkdirSync(tmpDir, { recursive: true });
    return path.join(tmpDir, "index.db");
  }
}

export class DocDriftStore {
  private readonly rootPath: string;
  private readonly db: Database.Database;

  constructor(rootPath: string) {
    this.rootPath = path.resolve(rootPath);
    const dbPath = resolveDbPath(this.rootPath);
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS docs (
        file_path TEXT PRIMARY KEY,
        extension TEXT NOT NULL,
        mtime_ms REAL NOT NULL,
        size_bytes INTEGER NOT NULL,
        authority_rank INTEGER NOT NULL,
        line_count INTEGER NOT NULL,
        fact_count INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS facts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_path TEXT NOT NULL REFERENCES docs(file_path) ON DELETE CASCADE,
        line INTEGER NOT NULL,
        section TEXT NOT NULL,
        category TEXT NOT NULL,
        topic_key TEXT NOT NULL,
        topic_label TEXT NOT NULL,
        normalized_value TEXT NOT NULL,
        display_value TEXT NOT NULL,
        quote TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_facts_topic ON facts(category, topic_key);
      CREATE INDEX IF NOT EXISTS idx_facts_file ON facts(file_path);

      CREATE TABLE IF NOT EXISTS passages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_path TEXT NOT NULL REFERENCES docs(file_path) ON DELETE CASCADE,
        line INTEGER NOT NULL,
        section TEXT NOT NULL,
        text TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_passages_file ON passages(file_path);

      CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(
        file_path,
        section,
        category,
        topic_key,
        topic_label,
        display_value,
        quote,
        content='facts',
        content_rowid='id',
        tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS facts_ai AFTER INSERT ON facts BEGIN
        INSERT INTO facts_fts(rowid, file_path, section, category, topic_key, topic_label, display_value, quote)
        VALUES (new.id, new.file_path, new.section, new.category, new.topic_key, new.topic_label, new.display_value, new.quote);
      END;

      CREATE TRIGGER IF NOT EXISTS facts_ad AFTER DELETE ON facts BEGIN
        INSERT INTO facts_fts(facts_fts, rowid, file_path, section, category, topic_key, topic_label, display_value, quote)
        VALUES ('delete', old.id, old.file_path, old.section, old.category, old.topic_key, old.topic_label, old.display_value, old.quote);
      END;

      CREATE VIRTUAL TABLE IF NOT EXISTS passages_fts USING fts5(
        file_path,
        section,
        text,
        content='passages',
        content_rowid='id',
        tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS passages_ai AFTER INSERT ON passages BEGIN
        INSERT INTO passages_fts(rowid, file_path, section, text)
        VALUES (new.id, new.file_path, new.section, new.text);
      END;

      CREATE TRIGGER IF NOT EXISTS passages_ad AFTER DELETE ON passages BEGIN
        INSERT INTO passages_fts(passages_fts, rowid, file_path, section, text)
        VALUES ('delete', old.id, old.file_path, old.section, old.text);
      END;
    `);
  }

  public close(): void {
    this.db.close();
  }

  public async scan(options?: { force?: boolean; authorityOrder?: string[] }): Promise<ScanSummary> {
    const start = performance.now();
    const config = loadConfig(this.rootPath);
    if (options?.authorityOrder && options.authorityOrder.length > 0) {
      config.authorityOrder = options.authorityOrder;
    }

    const files = discoverFiles(this.rootPath, config);
    const existingRows = this.db
      .prepare("SELECT file_path, mtime_ms, size_bytes, authority_rank FROM docs")
      .all() as Array<{
      file_path: string;
      mtime_ms: number;
      size_bytes: number;
      authority_rank: number;
    }>;

    const existingMap = new Map(existingRows.map((r) => [r.file_path, r]));
    const currentRelPaths = new Set<string>();

    let docsSkippedUnchanged = 0;
    const toUpsert: Array<{ parsed: Awaited<ReturnType<typeof parseDocument>>; facts: ReturnType<typeof extractFactsFromDoc> }> = [];

    for (const absPath of files) {
      const relPath =
        path.resolve(this.rootPath) === path.resolve(absPath)
          ? path.basename(absPath)
          : path.relative(this.rootPath, absPath).replace(/\\/g, "/");
      currentRelPaths.add(relPath);

      const stat = fs.statSync(absPath);
      const existing = existingMap.get(relPath);
      if (
        !options?.force &&
        existing &&
        Math.abs(existing.mtime_ms - stat.mtimeMs) < 1 &&
        existing.size_bytes === stat.size &&
        !options?.authorityOrder
      ) {
        docsSkippedUnchanged++;
        continue;
      }

      const parsed = await parseDocument(this.rootPath, absPath, config);
      const facts = extractFactsFromDoc(parsed);
      toUpsert.push({ parsed, facts });
    }

    const deleteDocStmt = this.db.prepare("DELETE FROM docs WHERE file_path = ?");
    const insertDocStmt = this.db.prepare(`
      INSERT INTO docs (file_path, extension, mtime_ms, size_bytes, authority_rank, line_count, fact_count)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertFactStmt = this.db.prepare(`
      INSERT INTO facts (file_path, line, section, category, topic_key, topic_label, normalized_value, display_value, quote)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertPassageStmt = this.db.prepare(`
      INSERT INTO passages (file_path, line, section, text)
      VALUES (?, ?, ?, ?)
    `);

    const upsertTransaction = this.db.transaction(() => {
      for (const { parsed, facts } of toUpsert) {
        deleteDocStmt.run(parsed.filePath);
        insertDocStmt.run(
          parsed.filePath,
          parsed.extension,
          parsed.mtimeMs,
          parsed.sizeBytes,
          parsed.authorityRank,
          parsed.lines.length,
          facts.length,
        );

        for (const f of facts) {
          insertFactStmt.run(
            f.filePath,
            f.line,
            f.section,
            f.category,
            f.topicKey,
            f.topicLabel,
            f.normalizedValue,
            f.displayValue,
            f.quote,
          );
        }

        for (const line of parsed.lines) {
          if (line.text.length >= 12) {
            insertPassageStmt.run(parsed.filePath, line.line, line.section, line.text);
          }
        }
      }

      // Prune deleted files
      for (const oldPath of existingMap.keys()) {
        if (!currentRelPaths.has(oldPath)) {
          deleteDocStmt.run(oldPath);
        }
      }
    });

    upsertTransaction();
    const docsScanned = toUpsert.length;

    const totalFacts = (
      this.db.prepare("SELECT COUNT(*) as c FROM facts").get() as { c: number }
    ).c;

    const contradictions = this.getContradictions();
    const durationMs = Number((performance.now() - start).toFixed(2));

    return {
      rootPath: this.rootPath,
      docsScanned,
      docsSkippedUnchanged,
      factsExtracted: totalFacts,
      contradictionsCount: contradictions.length,
      highSeverityCount: contradictions.filter((c) => c.severity === "HIGH").length,
      mediumSeverityCount: contradictions.filter((c) => c.severity === "MEDIUM").length,
      lowSeverityCount: contradictions.filter((c) => c.severity === "LOW").length,
      durationMs,
      contradictions,
    };
  }

  public getContradictions(filters?: {
    severity?: Severity;
    category?: FactCategory;
    filePath?: string;
    limit?: number;
  }): Contradiction[] {
    const rows = this.db
      .prepare(`
        SELECT
          f.file_path AS filePath,
          f.line AS line,
          f.section AS section,
          f.category AS category,
          f.topic_key AS topicKey,
          f.topic_label AS topicLabel,
          f.normalized_value AS normalizedValue,
          f.display_value AS displayValue,
          f.quote AS quote,
          d.authority_rank AS authorityRank,
          d.mtime_ms AS mtimeMs
        FROM facts f
        JOIN docs d ON d.file_path = f.file_path
      `)
      .all() as StoredFactRow[];

    let results = detectContradictions(rows);

    if (filters?.severity) {
      results = results.filter((c) => c.severity === filters.severity);
    }
    if (filters?.category) {
      results = results.filter((c) => c.category === filters.category);
    }
    if (filters?.filePath) {
      const target = filters.filePath.replace(/\\/g, "/").toLowerCase();
      results = results.filter((c) =>
        c.claims.some(
          (cl) =>
            cl.filePath.toLowerCase() === target ||
            cl.filePath.toLowerCase().endsWith(`/${target}`),
        ),
      );
    }
    if (filters?.limit && filters.limit > 0) {
      results = results.slice(0, filters.limit);
    }

    return results;
  }

  public searchFacts(
    queries: string[],
    options?: { category?: FactCategory; limit?: number },
  ): { facts: FactSearchHit[]; passages: PassageHit[] } {
    const limit = options?.limit ?? 10;
    const factHits = new Map<string, FactSearchHit>();
    const passageHits = new Map<string, PassageHit>();

    const factStmt = options?.category
      ? this.db.prepare(`
          SELECT
            f.file_path AS filePath,
            f.line AS line,
            f.section AS section,
            f.category AS category,
            f.topic_key AS topicKey,
            f.topic_label AS topicLabel,
            f.display_value AS displayValue,
            f.quote AS quote,
            bm25(facts_fts) AS score
          FROM facts_fts
          JOIN facts f ON f.id = facts_fts.rowid
          WHERE facts_fts MATCH ? AND f.category = ?
          ORDER BY score
          LIMIT ?
        `)
      : this.db.prepare(`
          SELECT
            f.file_path AS filePath,
            f.line AS line,
            f.section AS section,
            f.category AS category,
            f.topic_key AS topicKey,
            f.topic_label AS topicLabel,
            f.display_value AS displayValue,
            f.quote AS quote,
            bm25(facts_fts) AS score
          FROM facts_fts
          JOIN facts f ON f.id = facts_fts.rowid
          WHERE facts_fts MATCH ?
          ORDER BY score
          LIMIT ?
        `);

    const passageStmt = this.db.prepare(`
      SELECT
        p.file_path AS filePath,
        p.line AS line,
        p.section AS section,
        p.text AS text,
        bm25(passages_fts) AS score
      FROM passages_fts
      JOIN passages p ON p.id = passages_fts.rowid
      WHERE passages_fts MATCH ?
      ORDER BY score
      LIMIT ?
    `);

    for (const rawQ of queries) {
      const ftsQ = sanitizeFtsQuery(rawQ);
      if (!ftsQ) continue;

      try {
        const rows = (
          options?.category
            ? factStmt.all(ftsQ, options.category, limit)
            : factStmt.all(ftsQ, limit)
        ) as FactSearchHit[];
        for (const r of rows) {
          const k = `${r.filePath}:${r.line}:${r.topicKey}`;
          const prev = factHits.get(k);
          if (!prev || r.score < prev.score) factHits.set(k, r);
        }
      } catch {
        // Ignore malformed FTS query fragments
      }

      try {
        const pRows = passageStmt.all(ftsQ, limit) as PassageHit[];
        for (const p of pRows) {
          const k = `${p.filePath}:${p.line}`;
          const prev = passageHits.get(k);
          if (!prev || p.score < prev.score) passageHits.set(k, p);
        }
      } catch {
        // Ignore malformed FTS query fragments
      }
    }

    return {
      facts: [...factHits.values()].sort((a, b) => a.score - b.score).slice(0, limit),
      passages: [...passageHits.values()].sort((a, b) => a.score - b.score).slice(0, limit),
    };
  }

  public listDocs(): Array<{
    filePath: string;
    extension: string;
    authorityRank: number;
    lineCount: number;
    factCount: number;
    mtimeIso: string;
  }> {
    const rows = this.db
      .prepare(`
        SELECT file_path, extension, authority_rank, line_count, fact_count, mtime_ms
        FROM docs
        ORDER BY authority_rank ASC, file_path ASC
      `)
      .all() as Array<{
      file_path: string;
      extension: string;
      authority_rank: number;
      line_count: number;
      fact_count: number;
      mtime_ms: number;
    }>;

    return rows.map((r) => ({
      filePath: r.file_path,
      extension: r.extension,
      authorityRank: r.authority_rank,
      lineCount: r.line_count,
      factCount: r.fact_count,
      mtimeIso: new Date(r.mtime_ms).toISOString(),
    }));
  }

  public async checkDoc(filePathInput: string): Promise<{
    targetDoc: string;
    extractedFactsCount: number;
    contradictions: Contradiction[];
    impactedDocs: string[];
  }> {
    // Re-scan incrementally so latest edits are picked up in milliseconds
    await this.scan();

    const normalizedTarget = path.isAbsolute(filePathInput)
      ? path.relative(this.rootPath, filePathInput).replace(/\\/g, "/")
      : filePathInput.replace(/\\/g, "/");

    const contradictions = this.getContradictions({ filePath: normalizedTarget });
    const impacted = new Set<string>();
    for (const c of contradictions) {
      for (const claim of c.claims) {
        if (claim.filePath.toLowerCase() !== normalizedTarget.toLowerCase()) {
          impacted.add(claim.filePath);
        }
      }
    }

    const docRow = this.db
      .prepare("SELECT file_path, fact_count FROM docs WHERE lower(file_path) = lower(?) OR lower(file_path) LIKE lower(?)")
      .get(normalizedTarget, `%/${normalizedTarget}`) as
      | { file_path: string; fact_count: number }
      | undefined;

    return {
      targetDoc: docRow?.file_path ?? normalizedTarget,
      extractedFactsCount: docRow?.fact_count ?? 0,
      contradictions,
      impactedDocs: [...impacted].sort(),
    };
  }
}
