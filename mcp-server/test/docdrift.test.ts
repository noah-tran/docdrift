import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { zipSync, strToU8 } from "fflate";
import { DocDriftStore } from "../src/db.js";
import { parseDocxBuffer } from "../src/parser.js";

const EXAMPLES_DIR = path.resolve(import.meta.dirname, "../../examples/docs");

test("scans examples/docs and detects all key cross-document contradictions", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "docdrift-test-"));
  for (const file of fs.readdirSync(EXAMPLES_DIR)) {
    fs.copyFileSync(path.join(EXAMPLES_DIR, file), path.join(tmpDir, file));
  }

  const store = new DocDriftStore(tmpDir);
  try {
    const summary = store.scan();

    assert.equal(summary.docsScanned, 5);
    assert.ok(summary.factsExtracted >= 15, `expected >= 15 facts, got ${summary.factsExtracted}`);
    assert.ok(
      summary.contradictionsCount >= 7,
      `expected >= 7 contradictions, got ${summary.contradictionsCount}`,
    );

    const byTopic = new Map(summary.contradictions.map((c) => [c.topicKey, c]));

    // 1. Trial duration: 7d (pricing.md) vs 14d (faq.md & onboarding-email.md "2-week")
    const trial = byTopic.get("free_trial_duration");
    assert.ok(trial, "expected free_trial_duration contradiction");
    assert.equal(trial.severity, "HIGH");
    assert.equal(trial.canonicalSuggestion.filePath, "pricing.md");
    assert.equal(trial.canonicalSuggestion.displayValue, "7 days");
    assert.ok(
      trial.claims.some((c) => c.filePath === "onboarding-email.md" && c.normalizedValue === "14d"),
      "expected 2-week trial in onboarding-email.md normalized to 14d",
    );

    // 2. Pro monthly pricing: $49/user/mo vs $39/user/mo
    const proPrice = byTopic.get("pricing:pro:month");
    assert.ok(proPrice, "expected pricing:pro:month contradiction");
    assert.equal(proPrice.canonicalSuggestion.filePath, "pricing.md");
    assert.equal(proPrice.canonicalSuggestion.displayValue, "$49/user/mo");

    // 3. Pro seat limit: 10 seats vs 5 seats
    const proSeats = byTopic.get("seat_limit:pro");
    assert.ok(proSeats, "expected seat_limit:pro contradiction");
    assert.equal(proSeats.severity, "MEDIUM");

    // 4. Uptime SLA: 99.95% vs 99.9%
    const sla = byTopic.get("uptime_sla");
    assert.ok(sla, "expected uptime_sla contradiction");

    // 5. Refund window: 14d (terms) vs 30d (faq)
    const refund = byTopic.get("refund_window");
    assert.ok(refund, "expected refund_window contradiction");
    assert.equal(refund.canonicalSuggestion.filePath, "terms-of-service.md");

    // 6. SSO tier gating: Enterprise only vs Pro & Enterprise
    const sso = byTopic.get("feature_tier:sso");
    assert.ok(sso, "expected feature_tier:sso contradiction");

    // 7. Audit log retention: 90d vs 30d
    const retention = byTopic.get("retention:audit_log");
    assert.ok(retention, "expected retention:audit_log contradiction");

    // Incremental re-scan skips unchanged files
    const rescan = store.scan();
    assert.equal(rescan.docsScanned, 0);
    assert.equal(rescan.docsSkippedUnchanged, 5);

    // checkDoc on faq.md surfaces impacted docs
    const faqCheck = store.checkDoc("faq.md");
    assert.equal(faqCheck.targetDoc, "faq.md");
    assert.ok(faqCheck.contradictions.length >= 4);
    assert.ok(faqCheck.impactedDocs.includes("pricing.md"));

    // FTS5 search_facts works with synonyms
    const search = store.searchFacts(["money back", "refund policy", "guarantee"]);
    assert.ok(search.facts.length >= 2);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parses DOCX XML paragraphs and detects contradictions across .docx and .md", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "docdrift-docx-"));

  // Build a minimal valid DOCX archive in memory
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
  <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Sales Deck</w:t></w:r></w:p>
      <w:p><w:r><w:t>All new customers enjoy a 30-day free trial.</w:t></w:r></w:p>
    </w:body>
  </w:document>`;
  const zipped = zipSync({ "word/document.xml": strToU8(docXml) });
  const docxBuf = Buffer.from(zipped);

  const lines = parseDocxBuffer(docxBuf);
  assert.equal(lines.length, 2);
  assert.equal(lines[1].section, "Sales Deck");

  fs.writeFileSync(path.join(tmpDir, "sales-deck.docx"), docxBuf);
  fs.writeFileSync(
    path.join(tmpDir, "pricing.md"),
    "# Pricing\n\nNew accounts include a **7-day free trial**.\n",
  );

  const store = new DocDriftStore(tmpDir);
  try {
    const summary = store.scan();
    assert.equal(summary.docsScanned, 2);
    assert.equal(summary.contradictionsCount, 1);
    assert.equal(summary.contradictions[0].topicKey, "free_trial_duration");
    assert.equal(summary.contradictions[0].canonicalSuggestion.filePath, "pricing.md");
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
