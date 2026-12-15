import type { Contradiction, ContradictionClaim, FactCategory, Severity } from "./types.js";

const HIGH_SEVERITY_CATEGORIES = new Set<FactCategory>([
  "pricing",
  "trial_duration",
  "refund_payment",
  "sla_uptime",
  "feature_tier",
]);

function categorySeverity(category: FactCategory): Severity {
  if (HIGH_SEVERITY_CATEGORIES.has(category)) return "HIGH";
  if (category === "seat_limit" || category === "quota_limit") return "MEDIUM";
  return "LOW";
}

function severityOrder(severity: Severity): number {
  if (severity === "HIGH") return 0;
  if (severity === "MEDIUM") return 1;
  return 2;
}

export interface StoredFactRow {
  filePath: string;
  line: number;
  section: string;
  category: FactCategory;
  topicKey: string;
  topicLabel: string;
  normalizedValue: string;
  displayValue: string;
  quote: string;
  authorityRank: number;
  mtimeMs: number;
}

/**
 * Deterministically groups extracted facts across documents and surfaces
 * real cross-document contradictions (2+ distinct normalized values across files).
 */
export function detectContradictions(rows: StoredFactRow[]): Contradiction[] {
  const byTopic = new Map<string, StoredFactRow[]>();

  for (const row of rows) {
    const key = `${row.category}::${row.topicKey}`;
    const list = byTopic.get(key) ?? [];
    list.push(row);
    byTopic.set(key, list);
  }

  const contradictions: Contradiction[] = [];
  let seq = 1;

  for (const [, group] of byTopic) {
    const distinctNormalized = new Set(group.map((g) => g.normalizedValue));
    if (distinctNormalized.size < 2) continue;

    // Require at least 2 distinct files OR clear internal contradiction across sections
    const distinctFiles = new Set(group.map((g) => g.filePath));
    if (distinctFiles.size < 2) continue;

    // Deduplicate identical (filePath, normalizedValue) keeping the earliest line
    const bestPerFileVal = new Map<string, StoredFactRow>();
    for (const row of group) {
      const k = `${row.filePath}::${row.normalizedValue}`;
      const existing = bestPerFileVal.get(k);
      if (!existing || row.line < existing.line) {
        bestPerFileVal.set(k, row);
      }
    }

    const claims: ContradictionClaim[] = [...bestPerFileVal.values()]
      .sort((a, b) => {
        if (a.authorityRank !== b.authorityRank) return a.authorityRank - b.authorityRank;
        if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
        return a.filePath.localeCompare(b.filePath);
      })
      .map((r) => ({
        filePath: r.filePath,
        line: r.line,
        section: r.section,
        normalizedValue: r.normalizedValue,
        displayValue: r.displayValue,
        quote: r.quote,
        authorityRank: r.authorityRank,
        mtimeMs: r.mtimeMs,
      }));

    const canonical = claims[0];
    const second = claims[1];
    const reason =
      second && canonical.authorityRank < second.authorityRank
        ? `Higher document authority (${canonical.filePath})`
        : `Most recently modified (${canonical.filePath})`;

    const sample = group[0];
    const distinctDisplayValues = [...new Set(claims.map((c) => c.displayValue))];

    contradictions.push({
      id: `DRIFT-${String(seq++).padStart(3, "0")}`,
      severity: categorySeverity(sample.category),
      category: sample.category,
      topicKey: sample.topicKey,
      topicLabel: sample.topicLabel,
      distinctValues: distinctDisplayValues,
      canonicalSuggestion: {
        filePath: canonical.filePath,
        line: canonical.line,
        displayValue: canonical.displayValue,
        reason,
      },
      claims,
    });
  }

  contradictions.sort((a, b) => {
    const sDiff = severityOrder(a.severity) - severityOrder(b.severity);
    if (sDiff !== 0) return sDiff;
    return a.topicLabel.localeCompare(b.topicLabel);
  });

  // Re-number sequentially after final severity sort
  contradictions.forEach((c, idx) => {
    c.id = `DRIFT-${String(idx + 1).padStart(3, "0")}`;
  });

  return contradictions;
}
