# DocDrift — Cross-Document Contradiction Detector for Product Docs

> **Catch silent contradictions across PRDs, Pricing, FAQs, Onboarding, and Terms before customers do.**
> **0 background tokens · Local Markdown, DOCX, PDF & HTML + SQLite FTS5 · Deterministic Fact Engine.**

<p align="center">
  <img src="./assets/demo.svg" alt="DocDrift 10-second cross-document contradiction scan demo" width="100%" />
</p>

```text
> /docdrift:scan ./examples/docs

⚡ DOCDRIFT SCAN · 8 Contradictions (6 HIGH · 2 MEDIUM)

HIGH · Free Trial Duration (DRIFT-001)
  ✓ Canonical: pricing.md:3 → 7 days
  ✗ Drift:     faq.md:6 → 14 days  |  onboarding-email.md:7 → 14 days (2 weeks)

HIGH · Pro Plan Pricing (monthly) (DRIFT-003)
  ✓ Canonical: pricing.md:11 → $49/user/mo
  ✗ Drift:     faq.md:9 → $39/user/mo

HIGH · SSO / SAML Availability (DRIFT-005)
  ✓ Canonical: pricing.md:18 → Enterprise
  ✗ Drift:     prd-q2-enterprise.md:7 → Enterprise & Pro

---
Scanned 5 docs · 20 facts indexed · 4.2ms · 0 background tokens · Local SQLite FTS5
```

---

## Why DocDrift?

Every product team has the same silent bug: you update a rule in one place (*"Free trial reduced from 14 to 7 days"*, *"Pro is now $49/user/mo"*, *"SSO moved to Enterprise"*), and 4 other documents — your FAQ, onboarding drip emails, Terms of Service, sales deck `.docx`, or Q2 PRD — **quietly become lies**.

Most "doc drift" tools only check code diffs against READMEs, and generic AI memory plugins dump raw files into your context window. **DocDrift** is built specifically for **product & business documents**:

| Capability | Dumping Docs into Chat | Generic RAG / Memory Plugins | **DocDrift** |
| :--- | :--- | :--- | :--- |
| **Idle / background tokens** | Massive context burn | High (watchers/embeddings) | **0 tokens (100% pull-only)** |
| **Unit normalization** | Misses `"2-week"` vs `"7-day"` | Fuzzy similarity only | **Deterministic (`2 weeks = 14d` vs `7d`)** |
| **File formats** | Copy-paste | Mostly Markdown only | **`.md`, `.mdx`, `.txt`, `.docx`, `.pdf`, `.html`** |
| **Infrastructure** | None | Vector DB / Docker / API keys | **1 local SQLite FTS5 file** |
| **Exact citations** | Hallucinates line numbers | Chunk-level guesswork | **Exact `file:line` + verbatim quote** |

---

## What Fact Categories Does It Detect?

DocDrift deterministically extracts and normalizes 7 high-impact product/business fact categories:

1. **Trial Duration** — normalizes days/weeks/months (`2-week free trial` = `14d` vs `7-day trial` = `7d`)
2. **Plan Pricing** — keyed by tier + billing cadence (`$49/user/mo` vs `$39/user/mo`)
3. **Seat & User Limits** — keyed by plan (`up to 10 seats` vs `up to 5 seats`)
4. **Quotas & Retention** — audit log/data retention, max file upload size (`50 MB` vs `25 MB`), API rate limits
5. **SLA & Support Response** — uptime guarantees (`99.95%` vs `99.9%`) and response SLAs (`4 hours` vs `24 hours`)
6. **Refund & Payment Terms** — refund windows (`14-day refund` vs `30-day money-back`), Net 30 vs Net 60
7. **Feature Tier Gating** — SSO/SAML, SCIM, HIPAA, Custom Domain, API Access tier availability

---

## Installation

### Option 1: Claude Plugin Marketplace (1-Line)
```bash
/plugin marketplace add noah-tran/docdrift
/plugin install docdrift@docdrift
```

Then build the local MCP server once inside the installed plugin directory (or from your local clone):
```bash
cd mcp-server && npm install && npm run build
```

### Option 2: Local GitHub Clone (Claude Code / Claude Desktop / Cursor)
```bash
git clone https://github.com/noah-tran/docdrift.git
cd docdrift/mcp-server
npm install && npm run build
```

Point Claude Code or Claude Desktop's MCP config to `mcp-server/dist/index.js`:

```json
{
  "mcpServers": {
    "docdrift": {
      "command": "node",
      "args": ["/absolute/path/to/docdrift/mcp-server/dist/index.js"],
      "env": {
        "DOCDRIFT_DOCS_PATH": "/absolute/path/to/your/docs"
      }
    }
  }
}
```

---

## 30-Second Cold Start

Test DocDrift immediately on the 5 realistic SaaS docs bundled in [`examples/docs/`](./examples/docs) (Pricing, FAQ, Onboarding Email, Terms of Service, and Q2 Enterprise PRD):

1. **Run a full contradiction scan:**
   ```text
   /docdrift:scan ./examples/docs
   ```
2. **Run a pre-publish check on a single doc:**
   ```text
   /docdrift:check ./examples/docs/faq.md
   ```
3. **Verify what every doc says about a topic side-by-side:**
   ```text
   /docdrift:verify "refund policy and money-back guarantee"
   ```

---

## Commands & MCP Tools Reference

| Command | MCP Tool(s) | What it does |
| :--- | :--- | :--- |
| `/docdrift:scan [folder]` | `scan_docs` | Incrementally indexes `.md`/`.docx`/`.pdf`/`.html`/`.txt` into SQLite FTS5 and returns all cross-document contradictions ranked by severity. |
| `/docdrift:check <file>` | `check_doc` | Pre-publish drift check for 1 changed document; lists exact conflicts and every other doc that must be updated. |
| `/docdrift:verify "<topic>"` | `search_facts` | Uses Host-LLM query expansion (4–6 synonyms) over SQLite FTS5 to compare how every doc describes a rule or policy. |
| — | `get_contradictions`, `list_docs` | Filter contradictions by severity/category/file or inspect indexed docs and authority ranks. |

---

## Customizing Source-of-Truth Authority (Optional)

By default, DocDrift ranks canonical authority as:
`pricing` → `terms / legal / sla` → `prd / spec` → `docs / help` → `faq` → `onboarding / email` → `sales / marketing` (tie-broken by newest modification time).

To override this for your workspace, add a `.docdrift.json` file in your docs root:

```json
{
  "authorityOrder": ["pricing.md", "terms-of-service.md", "prd/", "faq.md"],
  "ignorePatterns": ["archive/", "drafts/"]
}
```

---

## License

MIT © [noah-tran](https://github.com/noah-tran)

## MCP Directory

Try DocDrift's tools, inspect its quality score, or test it online with MCP Inspector via its [Glama MCP Server listing](https://glama.ai/mcp/servers/@noah-tran/docdrift):

<a href="https://glama.ai/mcp/servers/@noah-tran/docdrift">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/@noah-tran/docdrift/badge" alt="DocDrift MCP server" />
</a>
