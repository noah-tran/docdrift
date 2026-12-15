export type FactCategory =
  | "trial_duration"
  | "pricing"
  | "seat_limit"
  | "quota_limit"
  | "sla_uptime"
  | "refund_payment"
  | "feature_tier";

export type Severity = "HIGH" | "MEDIUM" | "LOW";

export interface DocLine {
  line: number;
  section: string;
  text: string;
}

export interface ParsedDoc {
  filePath: string; // Relative path using forward slashes
  absolutePath: string;
  extension: string;
  mtimeMs: number;
  sizeBytes: number;
  authorityRank: number; // Lower number = higher authority
  lines: DocLine[];
}

export interface ExtractedFact {
  filePath: string;
  line: number;
  section: string;
  category: FactCategory;
  topicKey: string;
  topicLabel: string;
  normalizedValue: string;
  displayValue: string;
  quote: string;
}

export interface ContradictionClaim {
  filePath: string;
  line: number;
  section: string;
  normalizedValue: string;
  displayValue: string;
  quote: string;
  authorityRank: number;
  mtimeMs: number;
}

export interface Contradiction {
  id: string;
  severity: Severity;
  category: FactCategory;
  topicKey: string;
  topicLabel: string;
  distinctValues: string[];
  canonicalSuggestion: {
    filePath: string;
    line: number;
    displayValue: string;
    reason: string;
  };
  claims: ContradictionClaim[];
}

export interface DocDriftConfig {
  authorityOrder?: string[];
  ignorePatterns?: string[];
}

export interface ScanSummary {
  rootPath: string;
  docsScanned: number;
  docsSkippedUnchanged: number;
  factsExtracted: number;
  contradictionsCount: number;
  highSeverityCount: number;
  mediumSeverityCount: number;
  lowSeverityCount: number;
  durationMs: number;
  contradictions: Contradiction[];
}

export interface FactSearchHit {
  filePath: string;
  line: number;
  section: string;
  category: FactCategory;
  topicKey: string;
  topicLabel: string;
  displayValue: string;
  quote: string;
  score: number;
}

export interface PassageHit {
  filePath: string;
  line: number;
  section: string;
  text: string;
  score: number;
}
