---
name: scan
description: Scan a local folder of product documents (PRD, Pricing, FAQ, Onboarding, Terms — .md, .docx, .pdf, .html, .txt) and surface cross-document fact contradictions in milliseconds with 0 background tokens.
---

# /docdrift:scan — Cross-Document Contradiction Scan

You are auditing a local folder of product documents using the `docdrift` MCP server.

## Strict Rules
- **Never fabricate contradictions.** Only report conflicts backed by exact `file:line` quotes returned by `scan_docs` / `get_contradictions`.
- **Keep output compact & scannable** (< 1,000 tokens). Group by severity (`HIGH`, then `MEDIUM`/`LOW`).
- **Always propose a Canonical Source** based on `canonicalSuggestion` and ask the user to confirm before editing any files.

## Step 1: Run Deterministic Scan
Call `scan_docs({ root_path })` (if the user did not pass a folder, omit `root_path` so it uses `DOCDRIFT_DOCS_PATH` or the current working directory).

## Step 2: Render the Contradiction Report
If `contradictionsCount === 0`, report a clean pass with total docs scanned, facts extracted, and elapsed ms.

Otherwise, render this crisp layout:

```markdown
⚡ DOCDRIFT SCAN · <contradictionsCount> Contradictions (<highSeverityCount> HIGH · <mediumSeverityCount> MEDIUM)

### HIGH SEVERITY
1. **<topicLabel>** (`<id>`) — <distinctValues joined by " vs ">
   - ✅ Likely canonical: `<canonicalSuggestion.filePath>:<line>` → **<displayValue>** (*<reason>*)
   - ❌ Drift: `<otherFile>:<line>` → **<displayValue>** — *"<short quote>"*

### MEDIUM / LOW SEVERITY
...

### RECOMMENDED FIX CHECKLIST
- [ ] Update `<staleFile>:<line>` (<topicLabel>: <old> → <canonical>)

---
*Scanned <docsScanned + docsSkippedUnchanged> docs · <factsExtracted> facts · <durationMs>ms · 0 background tokens · Local SQLite FTS5*
```

Offer to apply the confirmed fixes to the stale Markdown files if the user replies "fix" or specifies which canonical values to keep.
