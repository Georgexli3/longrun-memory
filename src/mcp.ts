import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { ageAnnotation } from "./aging.js";
import { verify } from "./verify.js";
import type { Memory } from "./memory.js";
import { KINDS, type Kind, type Ref } from "./types.js";

export interface McpOptions {
  memory: Memory;
  codeRoot: string;
}

export interface ToolResult {
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const TOOLS: ToolDescriptor[] = [
  {
    name: "memory_write",
    description:
      "Write a new long-term memory. Entries are append-only. To update an existing entry, include `supersedes`.",
    inputSchema: {
      type: "object",
      required: ["kind", "title", "body"],
      properties: {
        kind: {
          type: "string",
          enum: KINDS,
          description:
            "project: durable facts about the code | pattern: recurring design pattern | reference: external system pointer | decision: 'we chose X because Y' | feedback: user/project preferences | scratch: local-only, not synced",
        },
        title: { type: "string" },
        body: { type: "string" },
        refs: {
          type: "array",
          items: {
            type: "object",
            required: ["path"],
            properties: {
              path: { type: "string" },
              symbol: { type: "string" },
              note: { type: "string" },
            },
          },
        },
        supersedes: {
          type: "array",
          items: { type: "string" },
          description: "Entry ids this new memory replaces.",
        },
        aged_after: {
          type: "string",
          description: "Optional override duration like '90d', '1y'.",
        },
      },
    },
  },
  {
    name: "memory_recall",
    description:
      "Search long-term memory with ranked results (symbol > title > body, recency, kind priority, aging penalty).",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string" },
        kind: { type: "string", enum: KINDS },
        limit: { type: "number", default: 20 },
        scope: { type: "string", enum: ["all", "own"], default: "all" },
        include_scratch: { type: "boolean", default: false },
      },
    },
  },
  {
    name: "memory_verify",
    description:
      "Check every memory ref against the current code. Reports stale (symbol moved) and dead (file removed).",
    inputSchema: {
      type: "object",
      properties: {
        quick: {
          type: "boolean",
          description: "Skip symbol resolution for speed (path-only check).",
          default: false,
        },
      },
    },
  },
  {
    name: "memory_ls",
    description: "List all live memory entries grouped by kind.",
    inputSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: KINDS } },
    },
  },
];

/**
 * Dispatch a tool call to the right handler. Exposed so tests can drive
 * the server without going through stdio and SDK internals.
 */
export async function dispatchTool(
  opts: McpOptions,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult> {
  switch (name) {
    case "memory_write":
      return handleWrite(opts, args);
    case "memory_recall":
      return handleRecall(opts, args);
    case "memory_verify":
      return handleVerify(opts, args);
    case "memory_ls":
      return handleLs(opts, args);
    default:
      return {
        isError: true,
        content: [{ type: "text", text: `unknown tool: ${name}` }],
      };
  }
}

async function handleWrite(
  opts: McpOptions,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const body = (args.body as string) ?? "";
  const kind = args.kind;
  const title = (args.title as string) ?? "";
  const refs = (args.refs as Ref[] | undefined) ?? [];
  const supersedes = (args.supersedes as string[] | undefined) ?? [];
  const aged_after = args.aged_after as string | undefined;
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `memory_write: kind must be one of ${KINDS.join(", ")} (got ${JSON.stringify(kind)})`,
        },
      ],
    };
  }
  try {
    const entry = await opts.memory.write({
      kind: kind as Kind,
      title,
      body,
      refs,
      supersedes,
      ...(aged_after ? { aged_after } : {}),
    });
    return {
      content: [
        {
          type: "text",
          text: `wrote ${entry.id} [${entry.kind}] "${entry.title}"`,
        },
      ],
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      isError: true,
      content: [{ type: "text", text: `memory_write failed: ${msg}` }],
    };
  }
}

async function handleRecall(
  opts: McpOptions,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const query = (args.query as string) ?? "";
  const kind = args.kind as Kind | undefined;
  const limit = (args.limit as number) ?? 20;
  const scope = (args.scope as "all" | "own" | undefined) ?? "all";
  const include_scratch = (args.include_scratch as boolean) ?? false;
  const result = await opts.memory.recall(query, {
    ...(kind ? { kind } : {}),
    limit,
    includeScratch: include_scratch,
    scope,
  });
  if (result.hits.length === 0) {
    return { content: [{ type: "text", text: "no matches" }] };
  }
  const lines = result.hits.map((h) => {
    const aging = ageAnnotation(h.entry) ?? "";
    const first = h.matches[0];
    return `[${h.entry.kind}] ${h.entry.id}  ${h.entry.title}${aging ? `  ${aging}` : ""}${
      first ? `\n  ${first.source}: ${first.snippet}` : ""
    }`;
  });
  return { content: [{ type: "text", text: lines.join("\n") }] };
}

async function handleVerify(
  opts: McpOptions,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const quick = (args.quick as boolean) ?? false;
  const entries = await opts.memory.list();
  const report = await verify(entries, {
    codeRoot: opts.codeRoot,
    resolveSymbols: !quick,
  });
  const lines = [
    `ok: ${report.ok.length}`,
    `stale: ${report.stale.length}`,
    `dead: ${report.dead.length}`,
    `aging: ${report.aging.length}`,
    ...report.stale.map((s) => `  stale  ${s.id}  ${s.reason}`),
    ...report.dead.map((d) => `  dead   ${d.id}  ${d.reason}`),
  ];
  return { content: [{ type: "text", text: lines.join("\n") }] };
}

async function handleLs(
  opts: McpOptions,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const kind = args.kind as Kind | undefined;
  const live = await opts.memory.live();
  const filtered = kind ? live.filter((e) => e.kind === kind) : live;
  if (filtered.length === 0) {
    return { content: [{ type: "text", text: "no memories" }] };
  }
  const byKind = new Map<string, string[]>();
  for (const e of filtered) {
    const list = byKind.get(e.kind) ?? [];
    list.push(`  ${e.id}  ${e.title}`);
    byKind.set(e.kind, list);
  }
  const out: string[] = [];
  for (const k of KINDS) {
    const lines = byKind.get(k);
    if (!lines || lines.length === 0) continue;
    out.push(`# ${k} (${lines.length})`);
    out.push(...lines);
  }
  return { content: [{ type: "text", text: out.join("\n") }] };
}

/**
 * Wire the handlers into an MCP `Server`. The tool surface is kept small
 * and dependable — the library's universal access pattern is the CLI; MCP
 * is here for agents that prefer tool-use over shelling out.
 */
export function buildServer(opts: McpOptions): Server {
  const server = new Server(
    { name: "longrun", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, (async (request) => {
    const { name, arguments: args } = request.params;
    return dispatchTool(opts, name, args ?? {});
  }) as Parameters<Server["setRequestHandler"]>[1]);

  return server;
}

export async function runStdio(opts: McpOptions): Promise<void> {
  const server = buildServer(opts);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
