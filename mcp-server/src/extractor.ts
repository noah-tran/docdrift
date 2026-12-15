import type { ExtractedFact, ParsedDoc } from "./types.js";

const TIER_NAMES = ["free", "starter", "basic", "pro", "plus", "team", "business", "enterprise"] as const;
type TierName = (typeof TIER_NAMES)[number];

const TIER_REGEX = /\b(free|starter|basic|pro|plus|team|business|enterprise)\b/gi;

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  fourteen: 14,
  thirty: 30,
  sixty: 60,
  ninety: 90,
};

function parseNumberToken(raw: string): number | null {
  const lower = raw.toLowerCase().trim();
  if (lower in WORD_NUMBERS) return WORD_NUMBERS[lower];
  const cleaned = lower.replace(/,/g, "");
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function durationToDays(value: number, unitRaw: string): number {
  const u = unitRaw.toLowerCase();
  if (u.startsWith("week") || u === "wk" || u === "wks") return value * 7;
  if (u.startsWith("month") || u === "mo" || u === "mos") return value * 30;
  if (u.startsWith("year") || u === "yr" || u === "yrs") return value * 365;
  return value;
}

function durationToHours(value: number, unitRaw: string): number {
  const u = unitRaw.toLowerCase();
  if (u.startsWith("min")) return Number((value / 60).toFixed(2));
  if (u.startsWith("day")) return value * 24;
  return value;
}

function normalizeTier(raw: string): TierName {
  const t = raw.toLowerCase();
  if (t === "basic") return "starter";
  if (t === "plus") return "pro";
  return t as TierName;
}

function detectTiersInText(text: string): TierName[] {
  const found = new Set<TierName>();
  for (const m of text.matchAll(TIER_REGEX)) {
    const word = m[1].toLowerCase();
    const after = text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 16).toLowerCase();
    // Avoid matching "free trial" or "free migration" as the Free tier
    if (word === "free" && /^\s+(trial|migration|onboarding|support|setup)/.test(after)) {
      continue;
    }
    // Avoid matching "team size", "team members", "our team" as the Team tier
    if (word === "team") {
      const before = text.slice(Math.max(0, (m.index ?? 0) - 10), m.index ?? 0).toLowerCase();
      if (/^\s+(size|members?|mates?|will|can|is|are|has|have)\b/.test(after) || /\b(our|your|the|cloud)\s+$/.test(before)) {
        continue;
      }
    }
    found.add(normalizeTier(word));
  }
  return [...found];
}

function inferPrimaryTier(lineText: string, section: string): TierName | null {
  const inLine = detectTiersInText(lineText);
  if (inLine.length === 1) return inLine[0];
  if (inLine.length > 1) {
    // Prefer the first tier mentioned in a table row or bullet like "| Pro | $49/mo |"
    return inLine[0];
  }
  const inSection = detectTiersInText(section);
  if (inSection.length > 0) return inSection[inSection.length - 1];
  return null;
}

function stripMarkdownInline(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,;:!?]|$)/g, "$1$2");
}

function cleanQuote(text: string): string {
  const compact = stripMarkdownInline(text).replace(/\s+/g, " ").trim();
  return compact.length > 180 ? `${compact.slice(0, 177)}...` : compact;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Deterministic, zero-LLM fact extraction for product & business documents.
 * Designed for high precision: only emits facts when clear signals match.
 */
export function extractFactsFromDoc(doc: ParsedDoc): ExtractedFact[] {
  const facts: ExtractedFact[] = [];
  const seenPerLine = new Set<string>();

  const pushFact = (fact: ExtractedFact): void => {
    const dedupeKey = `${fact.line}:${fact.category}:${fact.topicKey}:${fact.normalizedValue}`;
    if (seenPerLine.has(dedupeKey)) return;
    seenPerLine.add(dedupeKey);
    facts.push(fact);
  };

  for (const { line, section, text: rawText } of doc.lines) {
    const text = stripMarkdownInline(rawText);
    const lower = text.toLowerCase();
    const quote = cleanQuote(rawText);
    const tier = inferPrimaryTier(text, section);

    // 1. TRIAL DURATION (e.g., "14-day free trial", "2-week free trial", "7-day trial", "trial lasts 14 days")
    const trialRegexes = [
      /\b(\d+|one|two|three|four|seven|fourteen|thirty)[-\s]+(day|days|week|weeks|month|months)\s+(?:free\s+)?trial\b/gi,
      /\bfree\s+trial\b[^.!?;]{0,35}?\b(\d+|one|two|three|four|seven|fourteen|thirty)[-\s]+(day|days|week|weeks|month|months)\b/gi,
      /\btrial\s+(?:period|length|duration|lasts?|is|of)\s+(?:is\s+)?(\d+|one|two|three|four|seven|fourteen|thirty)[-\s]+(day|days|week|weeks|month|months)\b/gi,
    ];
    for (const rx of trialRegexes) {
      for (const m of text.matchAll(rx)) {
        const num = parseNumberToken(m[1]);
        if (num === null || num <= 0 || num > 365) continue;
        const days = durationToDays(num, m[2]);
        pushFact({
          filePath: doc.filePath,
          line,
          section,
          category: "trial_duration",
          topicKey: "free_trial_duration",
          topicLabel: "Free Trial Duration",
          normalizedValue: `${days}d`,
          displayValue: `${days} days` + (m[2].toLowerCase().startsWith("week") ? ` (${m[1]} ${m[2]})` : ""),
          quote,
        });
      }
    }

    // 2. PRICING (e.g., "$49/user/month", "$39 per seat/mo", "$290/year", "$99/month")
    const priceRegex =
      /\$\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/\s*(user|seat|member)\s*\/\s*(mo|month|yr|year)|per\s+(user|seat|member)\s*(?:\/|\s+per\s+)(mo|month|yr|year)|\/\s*(mo|month|yr|year)|per\s+(mo|month|yr|year))/gi;
    for (const m of text.matchAll(priceRegex)) {
      const amount = parseNumberToken(m[1]);
      if (amount === null) continue;
      const perUnitRaw = m[2] ?? m[4] ?? "";
      const cadenceRaw = (m[3] ?? m[5] ?? m[6] ?? m[7] ?? "").toLowerCase();
      const cadence = cadenceRaw.startsWith("y") ? "year" : "month";
      const unitNorm = perUnitRaw ? "seat" : "flat";
      const planKey = tier ?? "default";
      const topicKey = `pricing:${planKey}:${cadence}`;
      const topicLabel =
        planKey === "default"
          ? `Pricing (${cadence}ly)`
          : `${capitalize(planKey)} Plan Pricing (${cadence}ly)`;
      const displaySuffix = unitNorm === "seat" ? `/user/${cadence === "month" ? "mo" : "yr"}` : `/${cadence === "month" ? "mo" : "yr"}`;
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "pricing",
        topicKey,
        topicLabel,
        normalizedValue: `$${amount}/${unitNorm}/${cadence}`,
        displayValue: `$${amount}${displaySuffix}`,
        quote,
      });
    }

    // 3. SEAT / USER LIMITS (e.g., "up to 10 seats", "max 5 team members", "includes 10 users")
    const seatRegex =
      /\b(?:up\s+to|max(?:imum)?(?:\s+of)?|includes?|limit(?:ed)?\s+to)\s+(\d+(?:,\d{3})*)\s+(seats?|users?|team\s+members?|members?)\b/gi;
    for (const m of text.matchAll(seatRegex)) {
      const count = parseNumberToken(m[1]);
      if (count === null || count <= 0) continue;
      const planKey = tier ?? "default";
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "seat_limit",
        topicKey: `seat_limit:${planKey}`,
        topicLabel:
          planKey === "default" ? "Seat Limit" : `${capitalize(planKey)} Plan Seat Limit`,
        normalizedValue: `${count}_seats`,
        displayValue: `${count} seats`,
        quote,
      });
    }

    // 4. QUOTA / RETENTION / UPLOAD LIMITS
    // 4a. Audit log / data retention (e.g., "90-day audit log retention", "audit logs retained for 30 days")
    const retentionRegexes = [
      /\b(\d+)[-\s]+(day|days|month|months|year|years)\s+(audit\s+logs?|data|log|backup)\s+retention\b/gi,
      /\b(audit\s+logs?|data|logs?|backups?)\s+(?:are\s+)?(?:retained|stored|kept)\s+(?:for\s+)?(\d+)[-\s]+(day|days|month|months|year|years)\b/gi,
    ];
    for (const m of text.matchAll(retentionRegexes[0])) {
      const num = parseNumberToken(m[1]);
      if (num === null) continue;
      const days = durationToDays(num, m[2]);
      const subject = m[3].toLowerCase().includes("audit") ? "audit_log" : m[3].toLowerCase().replace(/s$/, "");
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "quota_limit",
        topicKey: `retention:${subject}`,
        topicLabel: `${subject === "audit_log" ? "Audit Log" : capitalize(subject)} Retention`,
        normalizedValue: `${days}d`,
        displayValue: `${days} days`,
        quote,
      });
    }
    for (const m of text.matchAll(retentionRegexes[1])) {
      const num = parseNumberToken(m[2]);
      if (num === null) continue;
      const days = durationToDays(num, m[3]);
      const subject = m[1].toLowerCase().includes("audit") ? "audit_log" : m[1].toLowerCase().replace(/s$/, "");
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "quota_limit",
        topicKey: `retention:${subject}`,
        topicLabel: `${subject === "audit_log" ? "Audit Log" : capitalize(subject)} Retention`,
        normalizedValue: `${days}d`,
        displayValue: `${days} days`,
        quote,
      });
    }

    // 4b. File upload limit (e.g., "50 MB max upload", "file uploads up to 25MB")
    const uploadRegex =
      /\b(?:max(?:imum)?\s+(?:file\s+)?(?:upload|attachment)\s+(?:size\s+)?(?:of\s+|is\s+)?(\d+(?:\.\d+)?)\s*(mb|gb)|(\d+(?:\.\d+)?)\s*(mb|gb)\s+max(?:imum)?\s+(?:file\s+)?(?:upload|attachment)|(?:file\s+)?uploads?\s+(?:are\s+)?(?:limited\s+to|up\s+to)\s+(\d+(?:\.\d+)?)\s*(mb|gb))\b/gi;
    for (const m of text.matchAll(uploadRegex)) {
      const rawNum = m[1] ?? m[3] ?? m[5];
      const rawUnit = (m[2] ?? m[4] ?? m[6] ?? "mb").toLowerCase();
      const num = parseNumberToken(rawNum);
      if (num === null) continue;
      const mb = rawUnit === "gb" ? num * 1024 : num;
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "quota_limit",
        topicKey: "max_file_upload",
        topicLabel: "Max File Upload Size",
        normalizedValue: `${mb}MB`,
        displayValue: `${num} ${rawUnit.toUpperCase()}`,
        quote,
      });
    }

    // 4c. API rate limit (e.g., "1,000 requests/min", "500 API calls per minute")
    const rateRegex =
      /\b(\d+(?:,\d{3})*)\s+(?:api\s+)?(?:requests?|calls?)\s*(?:\/|\s+per\s+)(sec|second|min|minute|hr|hour)\b/gi;
    for (const m of text.matchAll(rateRegex)) {
      const count = parseNumberToken(m[1]);
      if (count === null) continue;
      const unitRaw = m[2].toLowerCase();
      const perMin = unitRaw.startsWith("sec")
        ? count * 60
        : unitRaw.startsWith("h")
          ? Number((count / 60).toFixed(2))
          : count;
      const planKey = tier ?? "default";
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "quota_limit",
        topicKey: `api_rate_limit:${planKey}`,
        topicLabel:
          planKey === "default" ? "API Rate Limit" : `${capitalize(planKey)} API Rate Limit`,
        normalizedValue: `${perMin}_req_per_min`,
        displayValue: `${count} req/${unitRaw.slice(0, 3)}`,
        quote,
      });
    }

    // 5. SLA UPTIME & SUPPORT RESPONSE TIME
    const uptimeRegex = /\b(99(?:\.\d{1,3})?%)\s*(?:uptime|availability|sla)\b|\b(?:uptime|availability)\s+(?:sla\s+)?(?:of\s+|is\s+)?(99(?:\.\d{1,3})?%)\b/gi;
    for (const m of text.matchAll(uptimeRegex)) {
      const pct = m[1] ?? m[2];
      if (!pct) continue;
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "sla_uptime",
        topicKey: "uptime_sla",
        topicLabel: "Uptime SLA",
        normalizedValue: pct,
        displayValue: `${pct} uptime`,
        quote,
      });
    }

    const responseSlaRegex =
      /\b(\d+)[-\s]+(hour|hours|hr|hrs|minute|minutes|min|day|days)\s+(?:support\s+)?response\s+(?:time|sla)\b|\bresponse\s+(?:time|sla)\s+(?:of\s+|within\s+|under\s+|is\s+)?(\d+)[-\s]+(hour|hours|hr|hrs|minute|minutes|min|day|days)\b/gi;
    for (const m of text.matchAll(responseSlaRegex)) {
      const rawNum = m[1] ?? m[3];
      const rawUnit = m[2] ?? m[4];
      const num = parseNumberToken(rawNum);
      if (num === null) continue;
      const hours = durationToHours(num, rawUnit);
      const planKey = tier ?? "default";
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "sla_uptime",
        topicKey: `response_sla:${planKey}`,
        topicLabel:
          planKey === "default"
            ? "Support Response SLA"
            : `${capitalize(planKey)} Support Response SLA`,
        normalizedValue: `${hours}h`,
        displayValue: `${num} ${rawUnit}`,
        quote,
      });
    }

    // 6. REFUND POLICY & PAYMENT TERMS
    const refundRegex =
      /\b(\d+|seven|fourteen|thirty|sixty)[-\s]+(day|days)\s+(?:money[-\s]?back|refund)\b|\brefunds?\s+(?:available\s+|offered\s+|requested\s+)?within\s+(\d+|seven|fourteen|thirty|sixty)[-\s]+(day|days)\b/gi;
    for (const m of text.matchAll(refundRegex)) {
      const rawNum = m[1] ?? m[3];
      const rawUnit = m[2] ?? m[4];
      const num = parseNumberToken(rawNum);
      if (num === null) continue;
      const days = durationToDays(num, rawUnit);
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "refund_payment",
        topicKey: "refund_window",
        topicLabel: "Refund Policy Window",
        normalizedValue: `${days}d`,
        displayValue: `${days}-day refund`,
        quote,
      });
    }
    if (/\bno\s+refunds?\b|\bnon[-\s]?refundable\b/i.test(lower) && !/\bafter\b/.test(lower)) {
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "refund_payment",
        topicKey: "refund_window",
        topicLabel: "Refund Policy Window",
        normalizedValue: "no_refunds",
        displayValue: "No refunds",
        quote,
      });
    }

    const netTermsRegex = /\bnet[-\s]?(15|30|45|60|90)\b/gi;
    for (const m of text.matchAll(netTermsRegex)) {
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "refund_payment",
        topicKey: "payment_terms",
        topicLabel: "Invoice Payment Terms",
        normalizedValue: `net_${m[1]}`,
        displayValue: `Net ${m[1]}`,
        quote,
      });
    }

    // 7. FEATURE TIER GATING (e.g., "SSO/SAML is available on Enterprise only", "SSO included in Pro and Enterprise")
    const gatedFeatures: Array<{ key: string; label: string; rx: RegExp }> = [
      { key: "sso", label: "SSO / SAML Availability", rx: /\b(sso|saml|single\s+sign[-\s]?on)\b/i },
      { key: "scim", label: "SCIM Provisioning Availability", rx: /\bscim\b/i },
      { key: "hipaa", label: "HIPAA Compliance Availability", rx: /\bhipaa\b/i },
      { key: "custom_domain", label: "Custom Domain Availability", rx: /\bcustom\s+domains?\b/i },
      { key: "api_access", label: "API Access Availability", rx: /\bapi\s+access\b/i },
    ];

    for (const feat of gatedFeatures) {
      if (!feat.rx.test(text)) continue;
      // Only trigger when the line explicitly states tier availability/gating
      if (!/\b(available|included|only|requires?|exclusive|on\s+the|tier|plan|plans)\b/i.test(text)) {
        continue;
      }
      const tiersInLine = detectTiersInText(text);
      if (tiersInLine.length === 0) continue;
      const sortedTiers = [...tiersInLine].sort();
      pushFact({
        filePath: doc.filePath,
        line,
        section,
        category: "feature_tier",
        topicKey: `feature_tier:${feat.key}`,
        topicLabel: feat.label,
        normalizedValue: sortedTiers.join("+"),
        displayValue: sortedTiers.map(capitalize).join(" & "),
        quote,
      });
    }
  }

  return facts;
}
