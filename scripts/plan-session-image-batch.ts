/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_BATCH_PLAN_LIMIT,
  SESSION_IMAGE_FALLBACK_KEY,
  buildSessionImageBatchPlan,
  parseSessionImageCatalog,
  resolveSessionImageTrackKey,
  type SessionImageBatchPlanOptions,
  type SessionImageTrackKey,
} from '../src/lib/session-images/catalog-core';

const USAGE = `Usage: npx --no-install tsx scripts/plan-session-image-batch.ts [options]

Print a deterministic dry-run request plan to stdout. This command never calls
a provider, network, database, storage service, or generation API.

Options:
  --track <key-or-name>  Restrict to one canonical track
  --offset <number>      Skip matching slots (default: 0)
  --limit <number>       Emit 1-${MAX_BATCH_PLAN_LIMIT} requests (default: 10)
  --help                 Show this help
`;

function requireOptionValue(args: readonly string[], index: number, option: string): string {
  const value = args[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`${option} requires a value`);
  }
  return value;
}

function parseInteger(value: string, option: string): number {
  if (!/^\d+$/u.test(value)) throw new Error(`${option} must be a non-negative integer`);
  return Number(value);
}

export function parseBatchPlannerArgs(args: readonly string[]): {
  help: boolean;
  options: SessionImageBatchPlanOptions;
} {
  let trackKey: SessionImageTrackKey | undefined;
  let offset: number | undefined;
  let limit: number | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--help') return { help: true, options: {} };
    if (arg === '--track') {
      const value = requireOptionValue(args, index, arg);
      const resolved = resolveSessionImageTrackKey(value);
      if (resolved === SESSION_IMAGE_FALLBACK_KEY) {
        throw new Error(`Unknown session-image track: ${value}`);
      }
      trackKey = resolved;
      index += 1;
      continue;
    }
    if (arg === '--offset') {
      offset = parseInteger(requireOptionValue(args, index, arg), arg);
      index += 1;
      continue;
    }
    if (arg === '--limit') {
      limit = parseInteger(requireOptionValue(args, index, arg), arg);
      index += 1;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { help: false, options: { trackKey, offset, limit } };
}

export async function runBatchPlanner(args: readonly string[]): Promise<string> {
  const parsedArgs = parseBatchPlannerArgs(args);
  if (parsedArgs.help) return USAGE;

  const filename = path.join(
    process.cwd(),
    'docs',
    'session-images',
    'prompt-library.json'
  );
  const source = await readFile(filename, 'utf8');
  const raw: unknown = JSON.parse(source) as unknown;
  const catalog = parseSessionImageCatalog(raw);
  return `${JSON.stringify(buildSessionImageBatchPlan(catalog, parsedArgs.options), null, 2)}\n`;
}

const isDirectExecution = process.argv[1]
  ? path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  : false;

if (isDirectExecution) {
  runBatchPlanner(process.argv.slice(2))
    .then((output) => process.stdout.write(output))
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : 'Unknown planner error'}\n`);
      process.exitCode = 1;
    });
}
