#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { DocDriftStore } from "./db.js";

const DEFAULT_ROOT = process.env.DOCDRIFT_DOCS_PATH || process.cwd();

function resolveDocsRoot(rootPath?: string): string {
  const candidate = path.resolve(rootPath?.trim() || DEFAULT_ROOT);
  if (!fs.existsSync(candidate)) {
    throw new Error(`Docs path does not exist: ${candidate}`);
  }
  return candidate;
}

const server = new McpServer({
  name: "docdrift",
  version: "1.1.0",
});

server.tool(
  "scan_docs",
  "Scan a local folder of product documents (.md, .mdx, .txt, .docx, .pdf, .html), index facts into SQLite FTS5, and detect cross-document contradictions (pricing, trial duration, seat limits, SLA, refund/payment terms, feature tier gating, quotas).",
  {
    root_path: z
      .string()
      .optional()
      .describe("Path to the local docs folder (defaults to DOCDRIFT_DOCS_PATH or cwd)"),
    force: z
      .boolean()
      .optional()
      .describe("Force full re-parse of all files even if unchanged"),
    authority_order: z
      .array(z.string())
      .optional()
      .describe("Optional ordered list of filenames/substrings from highest to lowest authority"),
  },
  async ({ root_path, force, authority_order }) => {
    const root = resolveDocsRoot(root_path);
    const store = new DocDriftStore(root);
    try {
      const summary = await store.scan({ force, authorityOrder: authority_order });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(summary, null, 2),
          },
        ],
      };
    } finally {
      store.close();
    }
  },
);

server.tool(
  "get_contradictions",
  "Retrieve detected cross-document contradictions from an indexed docs folder with optional filtering by severity, category, or file path.",
  {
    root_path: z.string().optional().describe("Path to the local docs folder"),
    severity: z.enum(["HIGH", "MEDIUM", "LOW"]).optional().describe("Filter by severity"),
    category: z
      .enum([
        "trial_duration",
        "pricing",
        "seat_limit",
        "quota_limit",
        "sla_uptime",
        "refund_payment",
        "feature_tier",
      ])
      .optional()
      .describe("Filter by fact category"),
    file_path: z
      .string()
      .optional()
      .describe("Filter to contradictions involving this relative filename/path"),
    limit: z.number().int().min(1).max(50).optional().describe("Max contradictions to return"),
  },
  async ({ root_path, severity, category, file_path, limit }) => {
    const root = resolveDocsRoot(root_path);
    const store = new DocDriftStore(root);
    try {
      await store.scan();
      const contradictions = store.getContradictions({
        severity,
        category,
        filePath: file_path,
        limit,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                rootPath: root,
                count: contradictions.length,
                contradictions,
              },
              null,
              2,
            ),
          },
        ],
      };
    } finally {
      store.close();
    }
  },
);

server.tool(
  "check_doc",
  "Pre-publish drift check for a single document against the rest of the docs folder. Returns contradictions involving this file and the list of other docs that need updating.",
  {
    file_path: z.string().describe("Relative or absolute path to the document being checked"),
    root_path: z
      .string()
      .optional()
      .describe("Path to the local docs folder (defaults to parent directory or DOCDRIFT_DOCS_PATH)"),
  },
  async ({ file_path, root_path }) => {
    const root = root_path
      ? resolveDocsRoot(root_path)
      : path.isAbsolute(file_path) && !process.env.DOCDRIFT_DOCS_PATH
        ? path.dirname(file_path)
        : resolveDocsRoot(undefined);
    const store = new DocDriftStore(root);
    try {
      const result = await store.checkDoc(file_path);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } finally {
      store.close();
    }
  },
);

server.tool(
  "search_facts",
  "Search extracted product facts and document passages using SQLite FTS5 with Host-LLM query expansion. Use 4-6 synonyms to verify what all docs say about a specific rule, limit, price, or policy.",
  {
    queries: z
      .array(z.string().min(1))
      .min(1)
      .max(8)
      .describe("4-6 domain synonyms or short phrases to search across all docs"),
    root_path: z.string().optional().describe("Path to the local docs folder"),
    category: z
      .enum([
        "trial_duration",
        "pricing",
        "seat_limit",
        "quota_limit",
        "sla_uptime",
        "refund_payment",
        "feature_tier",
      ])
      .optional()
      .describe("Optional fact category filter"),
    limit: z.number().int().min(1).max(30).optional().describe("Max hits per section (default 10)"),
  },
  async ({ queries, root_path, category, limit }) => {
    const root = resolveDocsRoot(root_path);
    const store = new DocDriftStore(root);
    try {
      await store.scan();
      const hits = store.searchFacts(queries, { category, limit });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                rootPath: root,
                queries,
                factsCount: hits.facts.length,
                passagesCount: hits.passages.length,
                ...hits,
              },
              null,
              2,
            ),
          },
        ],
      };
    } finally {
      store.close();
    }
  },
);

server.tool(
  "list_docs",
  "List all indexed documents in the local docs folder along with their authority rank, line count, extracted fact count, and last modified timestamp.",
  {
    root_path: z.string().optional().describe("Path to the local docs folder"),
  },
  async ({ root_path }) => {
    const root = resolveDocsRoot(root_path);
    const store = new DocDriftStore(root);
    try {
      await store.scan();
      const docs = store.listDocs();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                rootPath: root,
                totalDocs: docs.length,
                docs,
              },
              null,
              2,
            ),
          },
        ],
      };
    } finally {
      store.close();
    }
  },
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("DocDrift MCP server failed:", err);
  process.exit(1);
});
