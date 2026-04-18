import { existsSync, realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { serialize } from "../frontmatter.js";
import type { AdapterEntry, AdapterWriteOptions, AgentAdapter, Entry } from "../types.js";

const CC_MEMORY_DIR = "memory";

/**
 * Mirror longrun entries into the Claude Code project memory directory.
 *
 * CC encodes a project by its absolute filesystem path, with '/' replaced by
 * '-' and a leading '-'. Different VMs mount the same repo at different
 * paths, so their CC project dirs diverge — longrun normalises by deriving
 * the project dir from the current repo root.
 *
 * MVP scope: one-way materialisation (store → CC memory dir). Entries are
 * written with our frontmatter so they round-trip cleanly. CC reads the
 * markdown content regardless of frontmatter keys it doesn't understand.
 *
 * Harvesting CC's native writes (where the agent creates files without our
 * frontmatter) is future work — we track last-seen hashes in
 * sync-state.json so that the harvest pass will be additive.
 */
export class ClaudeCodeAdapter implements AgentAdapter {
  readonly name = "claude-code";

  constructor(private claudeHome: string = join(homedir(), ".claude")) {}

  async findMemoryRoot(repoRoot: string): Promise<string | null> {
    const projectDir = ccProjectDir(this.claudeHome, repoRoot);
    return projectDir;
  }

  async readEntries(): Promise<AdapterEntry[]> {
    // No-op in MVP. Harvesting CC's own writes requires parsing the format
    // CC produces and mapping to our entry schema; that's a v2 chapter.
    return [];
  }

  async writeEntries(entries: Entry[], opts: AdapterWriteOptions): Promise<void> {
    const projectDir = ccProjectDir(this.claudeHome, opts.repoRoot);
    const memoryDir = join(projectDir, CC_MEMORY_DIR);
    await mkdir(memoryDir, { recursive: true });

    for (const entry of entries) {
      const path = join(memoryDir, `${entry.id}.md`);
      // Idempotent: skip if we already wrote this id.
      if (existsSync(path)) continue;
      await writeFile(path, serialize(entry));
    }
  }
}

/**
 * Derive Claude Code's project-directory name for a repo root. CC uses the
 * absolute filesystem path with '/' replaced by '-'. We resolve symlinks
 * via realpath so `/var/...` and `/private/var/...` (macOS) collapse to a
 * single key — otherwise two VMs on "the same" repo could end up with
 * different CC project dirs.
 */
export function ccProjectDir(claudeHome: string, repoRoot: string): string {
  let abs = resolve(repoRoot);
  try {
    abs = realpathSync(abs);
  } catch {
    // Path doesn't exist on disk (e.g. tests using fake paths). Fall back
    // to the lexically-resolved path; tests that rely on this are checking
    // the encoding function, not the realpath behavior.
  }
  const encoded = abs.replace(/\//g, "-");
  return join(claudeHome, "projects", encoded);
}

