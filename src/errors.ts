export type Severity = "error" | "warn" | "info";

export type ErrorCode =
  | "no-remote"
  | "path-conflict"
  | "secret-detected"
  | "push-deferred"
  | "invalid-input"
  | "not-linked"
  | "unknown-kind"
  | "entry-not-found"
  | "frontmatter-invalid";

export interface StructuredError {
  severity: Severity;
  code: ErrorCode;
  message: string;
  hint?: string;
}

export class LongrunError extends Error {
  severity: Severity;
  code: ErrorCode;
  hint: string | undefined;
  rawMessage: string;

  constructor(opts: StructuredError) {
    super(formatLine(opts));
    this.name = "LongrunError";
    this.severity = opts.severity;
    this.code = opts.code;
    this.hint = opts.hint;
    this.rawMessage = opts.message;
  }

  toLine(): string {
    return formatLine({
      severity: this.severity,
      code: this.code,
      message: this.rawMessage,
      ...(this.hint ? { hint: this.hint } : {}),
    });
  }

  toJSON(): StructuredError {
    return {
      severity: this.severity,
      code: this.code,
      message: this.rawMessage,
      ...(this.hint ? { hint: this.hint } : {}),
    };
  }
}

function formatLine(e: StructuredError): string {
  const tail = e.hint ? `. ${e.hint}` : "";
  return `longrun: ${e.severity} ${e.code}: ${e.message}${tail}`;
}
