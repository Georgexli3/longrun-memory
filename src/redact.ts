import type { Memory } from "./memory.js";
import { LongrunError } from "./errors.js";
import { isUlid } from "./ulid.js";

export interface RedactOptions {
  reason?: string;
}

/**
 * Mark an entry as redacted by writing a superseding entry whose body is a
 * redaction marker. The original entry remains on disk (and in git history);
 * complete scrubbing requires `git filter-repo` which we don't run
 * automatically.
 */
export async function redact(
  memory: Memory,
  id: string,
  opts: RedactOptions = {},
): Promise<{ newId: string; scrubHint: string }> {
  if (!isUlid(id)) {
    throw new LongrunError({
      severity: "error",
      code: "invalid-input",
      message: `'${id}' is not a valid ulid`,
      hint: "run 'longrun ls' to see valid entry ids",
    });
  }
  const original = await memory.store.get(id);
  if (!original) {
    throw new LongrunError({
      severity: "error",
      code: "entry-not-found",
      message: `entry ${id} not found`,
    });
  }
  const reason = opts.reason ?? "redacted by agent";
  const replacement = await memory.write(
    {
      kind: original.kind,
      title: `[redacted] ${original.title}`,
      body: `[redacted: ${reason}]`,
      refs: [],
      supersedes: [original.id],
    },
    { bypassSecretScan: true },
  );
  return {
    newId: replacement.id,
    scrubHint:
      `original entry ${id}.md remains in git history. To scrub fully, run on the memory branch:\n` +
      `  git filter-repo --path entries/${id}.md --invert-paths --force`,
  };
}
