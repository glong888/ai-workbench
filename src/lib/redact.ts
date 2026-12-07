const SENSITIVE_QUERY_KEYS = new Set([
  "access_token",
  "refresh_token",
  "id_token",
  "api_key",
  "apikey",
  "token",
  "secret",
  "client_secret",
  "password",
  "passwd",
  "pwd",
  "auth",
  "key",
]);

function scrubUrls(input: string, count: { value: number }): string {
  return input.replace(/https?:\/\/[^\s<>"'`)\]}]+/gi, (match) => {
    let url: URL;
    try {
      url = new URL(match);
    } catch {
      return match;
    }
    let changed = false;
    if (url.username || url.password) {
      url.username = "";
      url.password = "";
      changed = true;
    }
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        url.searchParams.set(key, "REDACTED");
        changed = true;
      }
    }
    if (url.hash && url.hash.includes("=")) {
      const hashParams = new URLSearchParams(url.hash.slice(1));
      let hashChanged = false;
      for (const key of [...hashParams.keys()]) {
        if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
          hashParams.set(key, "REDACTED");
          hashChanged = true;
        }
      }
      if (hashChanged) {
        url.hash = `#${hashParams.toString()}`;
        changed = true;
      }
    }
    if (!changed) return match;
    count.value += 1;
    return url.toString();
  });
}

const REDACTION_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> = [
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[private-key-redacted]",
  },
  {
    pattern: /\b(Authorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: "$1[redacted]",
  },
  {
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
    replacement: "Bearer [redacted]",
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: "[jwt-redacted]",
  },
  {
    pattern: /\b(?:sk-ant-|sk-proj-|sk-|aiw_quota_|aiw_wb_|aiw_sq_|aiw_|ghp_|gho_|ghu_|ghs_|github_pat_|xox[baprs]-|AIza|re_)[A-Za-z0-9._-]{8,}\b/gi,
    replacement: "[secret-redacted]",
  },
  {
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: "[secret-redacted]",
  },
  {
    pattern: /\b(?:key|tok)[-_][A-Za-z0-9._-]{8,}\b/gi,
    replacement: "[secret-redacted]",
  },
  {
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: "[email]",
  },
  {
    pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
    replacement: "[phone]",
  },
];

export function scrubSensitiveForAi(input: string): { text: string; redactedCount: number } {
  const count = { value: 0 };
  let text = scrubUrls(input, count);
  for (const { pattern, replacement } of REDACTION_PATTERNS) {
    text = text.replace(pattern, (...args) => {
      count.value += 1;
      if (replacement.includes("$1") && typeof args[1] === "string") {
        return replacement.replace("$1", args[1]);
      }
      return replacement;
    });
  }
  return { text: text.trim(), redactedCount: count.value };
}
