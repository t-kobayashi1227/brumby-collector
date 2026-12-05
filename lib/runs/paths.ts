import { join } from 'node:path';
import { RUN_ID_PATTERN } from './time';

// npm scripts も next dev もリポジトリ直下で動くため、cwd を基準にする
// （__dirname は Next のバンドル後に変わるので使わない）。
export const SUUMO_DATA_DIR = join(process.cwd(), 'data', 'suumo');
export const ATHOME_DATA_DIR = join(process.cwd(), 'data', 'athome');

// run_id はURLからも渡されるため、形式を確かめてからパスに使う（../ などによるフォルダ外へのアクセスを防ぐ）。
export function runDirOf(runId: string, dataDir: string = SUUMO_DATA_DIR): string {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error(`run_idの形式が不正です: ${runId}`);
  }
  return join(dataDir, runId);
}
