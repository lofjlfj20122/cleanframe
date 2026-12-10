/**
 * check-integrity.mjs — 传文件前的完整性校验
 *
 * QQ / 微信 / 网盘 传 APK 偶尔会截断或损坏。这里把压缩包里每个条目
 * 解压出来重算 CRC32，和中央目录记录的比对；有一个对不上就说明文件坏了。
 *
 * 用法：node scripts/check-integrity.mjs [apk路径]
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readEntries, readEntryData, crc32 } from './zipkit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const apk = path.resolve(process.argv[2] || path.join(__dirname, '..', 'apk', '净帧-1.0.0.apk'));

if (!fs.existsSync(apk)) {
  console.error('找不到文件：' + apk);
  process.exit(1);
}

const buf = fs.readFileSync(apk);
const entries = readEntries(buf);

let bad = 0;
let checked = 0;
for (const e of entries) {
  try {
    const data = readEntryData(buf, e);
    const actual = crc32(data);
    if (actual !== e.crc) {
      bad += 1;
      console.log(`  ✘ CRC 不符: ${e.name}`);
    } else if (data.length !== e.size) {
      bad += 1;
      console.log(`  ✘ 长度不符: ${e.name} (${data.length} != ${e.size})`);
    }
    checked += 1;
  } catch (err) {
    bad += 1;
    console.log(`  ✘ 解压失败: ${e.name} — ${err.message}`);
  }
}

const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
const md5 = crypto.createHash('md5').update(buf).digest('hex');
const kb = (buf.length / 1024).toFixed(1);

console.log('\n  文件完整性校验');
console.log('  ─────────────────────────────────────────');
console.log(`  文件    ${path.basename(apk)}`);
console.log(`  大小    ${kb} KB (${buf.length} 字节)`);
console.log(`  条目    ${entries.length} 个，已校验 ${checked} 个`);
console.log(`  SHA256  ${sha256}`);
console.log(`  MD5     ${md5}`);
console.log('  ─────────────────────────────────────────');
if (bad === 0) {
  console.log('  ✔ 全部条目 CRC 正确，文件完好\n');
  process.exit(0);
}
console.log(`  ✘ ${bad} 个条目损坏，别传这个文件，重新打包\n`);
process.exit(1);
