import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOG_FILE, readManifest, type Manifest } from './manifest';
import { RUN_ID_PATTERN } from './time';

export interface RunEntry {
  run_id: string;
  manifest: Manifest | null;
  error: string | null;
}

export function listRuns(dataDir: string): RunEntry[] {
  if (!existsSync(dataDir)) return [];
  return readdirSync(dataDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && RUN_ID_PATTERN.test(d.name))
    .map((d) => d.name)
    .sort()
    .reverse()
    .map((runId) => {
      const result = readManifest(join(dataDir, runId));
      return result.ok
        ? { run_id: runId, manifest: result.manifest, error: null }
        : { run_id: runId, manifest: null, error: result.error };
    });
}

export function readLogTail(runDir: string, maxLines = 40): string[] {
  const path = join(runDir, LOG_FILE);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter((l) => l.length > 0);
  return lines.slice(-maxLines);
}
