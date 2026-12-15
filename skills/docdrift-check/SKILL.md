---
name: check
description: Pre-publish drift check for a single product document (PRD, Pricing, FAQ, Release Spec) against the rest of your docs folder. Shows direct contradictions and which other documents must be updated.
---

# /docdrift:check — Pre-Publish Document Drift Check

You are running a targeted pre-publish drift check for a single document using the `docdrift` MCP server.

## Step 1: Run Targeted Check
Call `check_doc({ file_path, root_path })`.

## Step 2: Render Impact Report
Present the results in this crisp format:

```markdown
⚡ DOCDRIFT PRE-PUBLISH CHECK · `<targetDoc>`

### CONTRADICTIONS INTRODUCED OR EXPOSED (<count>)
1. **<topicLabel>** (`<severity>`)
   - `<targetDoc>:<line>`: **<value>**
   - `<otherDoc>:<line>`: **<value>**
   - *Suggested truth:* `<canonicalSuggestion.filePath>` (**<displayValue>**)

### OTHER DOCS TO UPDATE BEFORE SHIPPING
- `<impactedDoc1>`
- `<impactedDoc2>`

---
*<extractedFactsCount> facts checked in `<targetDoc>` · 0 background tokens · Local SQLite FTS5*
```

If `contradictions` is empty, confirm that `<targetDoc>` has zero deterministic fact conflicts with the indexed corpus.
