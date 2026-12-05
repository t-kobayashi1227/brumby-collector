import { join } from 'node:path';
import { createServiceClient } from '../lib/db/supabaseClient';
import { importRun } from '../lib/import/apply';
import { runDirOf } from '../lib/runs/paths';
import { RUN_ID_PATTERN } from '../lib/runs/time';

try {
  process.loadEnvFile(join(process.cwd(), '.env.local'));
} catch {
  // .env.local が無い場合はそのまま
}

async function main(): Promise<number> {
  const runId = process.argv[2];
  if (!runId || !RUN_ID_PATTERN.test(runId)) {
    console.log('使い方: npm run import -- <run_id>（例: 20261205-143012）');
    return 1;
  }
  const client = createServiceClient();
  if (!client) {
    console.log('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定のため、取り込めません。');
    return 1;
  }

  const result = await importRun(client, runDirOf(runId));
  if (!result.ok) {
    console.log(`取り込みませんでした: ${result.error}`);
    return 1;
  }
  for (const w of result.result.warnings) console.log(`警告: ${w}`);
  const c = result.result.counts;
  console.log(`取り込み完了: ${runId}`);
  console.log(`新規 ${c.new} / 更新 ${c.updated} / 再掲載 ${c.reappeared} / 掲載終了 ${c.ended}`);
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error('予期しないエラーが発生しました:', err);
    process.exitCode = 1;
  });
