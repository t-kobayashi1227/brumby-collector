import { join } from 'node:path';
import { createServiceClient } from '../lib/db/supabaseClient';
import { importRun } from '../lib/import/apply';
import { runDirOf } from '../lib/runs/paths';
import { RUN_ID_PATTERN } from '../lib/runs/time';
import { SITE_CONFIGS, isSite } from '../lib/sites';

try {
  process.loadEnvFile(join(process.cwd(), '.env.local'));
} catch {
  // .env.local が無い場合はそのまま
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const siteIndex = args.indexOf('--site');
  const siteArg = siteIndex >= 0 ? args.splice(siteIndex, 2)[1] : 'suumo';
  const forceIndex = args.indexOf('--force');
  const force = forceIndex >= 0;
  if (force) args.splice(forceIndex, 1);
  const runId = args[0];
  if (!runId || !RUN_ID_PATTERN.test(runId) || !isSite(siteArg)) {
    console.log('使い方: npm run import -- <run_id> [--site suumo|athome] [--force]（例: 20261205-143012。既定は suumo。--force は件数が大きく減ったエリアがあっても取り込む）');
    return 1;
  }
  const site = siteArg;
  const client = createServiceClient();
  if (!client) {
    console.log('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定のため、取り込めません。');
    return 1;
  }

  const result = await importRun(client, runDirOf(runId, SITE_CONFIGS[site].dataDir), site, { allowDrop: force });
  if (!result.ok) {
    console.log(`取り込みませんでした: ${result.error}`);
    if (result.droppedAreas) {
      console.log('取得の失敗や解析の不具合でないことを確認したうえで取り込む場合は、--force を付けて再実行してください。');
    }
    return 1;
  }
  for (const w of result.result.warnings) console.log(`警告: ${w}`);
  const c = result.result.counts;
  console.log(`取り込み完了: ${runId}（${site}）`);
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
