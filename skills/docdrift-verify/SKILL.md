---
name: verify
description: Verify what all your product documents say about a specific rule, price, limit, SLA, or policy using Host-LLM query expansion over SQLite FTS5 (<1,000 tokens).
---

# /docdrift:verify — Side-by-Side Product Fact Verification

You are verifying a specific product rule, number, or policy across all local documents via the `docdrift` MCP server.

## Step 1: Host-LLM Query Expansion
Before calling `search_facts`, expand the user's question into **4–6 domain synonyms and short phrases**.

Examples:
- *"What do our docs say about refunds?"*
  → `queries: ["refund", "money back", "money-back", "guarantee", "non-refundable", "cancellation"]`
- *"Where do we mention SSO or SAML?"*
  → `queries: ["SSO", "SAML", "single sign-on", "enterprise auth", "identity provider"]`

Call `search_facts({ queries, root_path, limit: 12 })`.

## Step 2: Side-by-Side Comparison Table
Group the returned `facts` and `passages` by file and render a concise side-by-side table:

```markdown
### FACT CHECK · "<user topic>"

| Document | Line | Section | What it says | Status |
| :--- | :---: | :--- | :--- | :---: |
| `pricing.md` | 18 | Enterprise Plan | SSO and SAML on Enterprise only | ⚠️ Conflict |
| `prd-q2-enterprise.md` | 7 | Key Requirements | SSO / SAML included in Pro and Enterprise | ⚠️ Conflict |

**Verdict:** <1-2 sentence summary highlighting exact alignment or drift>
```

Never invent citations — only list lines returned by `search_facts`.
