import { LongrunError } from "./errors.js";

export interface SecretRule {
  name: string;
  pattern: RegExp;
  description: string;
}

/**
 * Curated set of secret patterns derived from the gitleaks ruleset
 * (https://github.com/gitleaks/gitleaks — MIT licensed). We cherry-pick the
 * patterns that catch the overwhelming majority of real leaks without
 * flagging harmless matches (UUIDs, normal hex strings, etc).
 */
export const RULES: SecretRule[] = [
  {
    name: "aws-access-key-id",
    pattern: /\bAKIA[0-9A-Z]{16}\b/,
    description: "AWS access key id",
  },
  {
    name: "aws-secret-access-key",
    pattern: /aws(.{0,20})?['"\s]*=[\s'"]*([A-Za-z0-9/+=]{40})\b/i,
    description: "AWS secret access key",
  },
  {
    name: "github-personal-access-token",
    pattern: /\bghp_[A-Za-z0-9]{36,}\b/,
    description: "GitHub personal access token",
  },
  {
    name: "github-fine-grained-pat",
    pattern: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/,
    description: "GitHub fine-grained PAT",
  },
  {
    name: "github-oauth",
    pattern: /\bgho_[A-Za-z0-9]{36,}\b/,
    description: "GitHub OAuth token",
  },
  {
    name: "gitlab-pat",
    pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/,
    description: "GitLab personal access token",
  },
  {
    name: "slack-token",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
    description: "Slack token",
  },
  {
    name: "stripe-live",
    pattern: /\bsk_live_[A-Za-z0-9]{24,}\b/,
    description: "Stripe live API key",
  },
  {
    name: "stripe-test",
    pattern: /\bsk_test_[A-Za-z0-9]{24,}\b/,
    description: "Stripe test API key",
  },
  {
    name: "openai-key",
    pattern: /\bsk-[A-Za-z0-9]{32,}\b/,
    description: "OpenAI-style API key",
  },
  {
    name: "anthropic-key",
    pattern: /\bsk-ant-(api|sid)[0-9]{2}-[A-Za-z0-9_-]{80,}\b/,
    description: "Anthropic API key",
  },
  {
    name: "google-api-key",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
    description: "Google API key",
  },
  {
    name: "jwt-token",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
    description: "JWT-formatted token",
  },
  {
    name: "pem-private-key",
    pattern: /-----BEGIN (RSA|DSA|EC|OPENSSH|PGP) PRIVATE KEY-----/,
    description: "PEM-encoded private key",
  },
  {
    name: "password-assignment",
    pattern: /\b(password|passwd|secret|token)\s*[:=]\s*['"][^'"\s]{6,}['"]/i,
    description: "hard-coded password assignment",
  },
];

export interface SecretMatch {
  rule: string;
  description: string;
  line: number;
  snippet: string;
}

export function scanForSecrets(text: string): SecretMatch[] {
  const lines = text.split("\n");
  const hits: SecretMatch[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    for (const rule of RULES) {
      const match = line.match(rule.pattern);
      if (match) {
        const rawSnippet = match[0];
        hits.push({
          rule: rule.name,
          description: rule.description,
          line: i + 1,
          snippet: rawSnippet.length > 40 ? `${rawSnippet.slice(0, 40)}…` : rawSnippet,
        });
      }
    }
  }
  return hits;
}

export function assertNoSecrets(text: string, allowOverride = false, override = false): void {
  const hits = scanForSecrets(text);
  if (hits.length === 0) return;
  if (allowOverride && override) return;
  const first = hits[0];
  if (!first) return;
  throw new LongrunError({
    severity: "error",
    code: "secret-detected",
    message: `entry contains value matching rule '${first.rule}' (${first.description}) at line ${first.line}: ${first.snippet}`,
    hint: "rewrite to describe structure, not values, or override with --i-know-what-im-doing (not recommended)",
  });
}
