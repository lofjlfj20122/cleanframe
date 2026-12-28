/**
 * latest-apk.mjs — 找 apk/ 里最新的安装包
 *
 * UI 测试读的是实际发布的东西，所以要读 APK 里的资源。
 * 以前每个脚本都写死 '净帧-1.0.x.apk'，一升版本全挂。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(here, '..', '..');

export function latestApk() {
  const dir = path.join(projectRoot, 'apk');
  const list = fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.apk'))
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  if (!list.length) throw new Error('apk/ 里没有安装包，先运行 node scripts/build-apk.mjs');
  return path.join(dir, list[0].f);
}
