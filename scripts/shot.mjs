/**
 * shot.mjs — 用已经安装的 Edge / Chrome 无头截图，肉眼验收界面
 * 用法：
 *   node scripts/shot.mjs http://127.0.0.1:8787 out.png [--width 390] [--height 844] [--dark]
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const url = args[0] || 'http://127.0.0.1:8787';
const out = path.resolve(args[1] || 'shot.png');
const get = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const width = Number(get('width', 390));
const height = Number(get('height', 844));
const dark = args.includes('--dark');

const candidates = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
];
const browser = candidates.find((p) => fs.existsSync(p));
if (!browser) {
  console.error('找不到 Edge / Chrome，无法截图');
  process.exit(1);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-shot-'));
fs.mkdirSync(out.replace(/[\\/][^\\/]+$/, ''), { recursive: true });

const flags = [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  `--user-data-dir=${profile}`,
  `--window-size=${width},${height}`,
  `--screenshot=${out}`,
  '--virtual-time-budget=6000',
];
if (dark) flags.push('--force-dark-mode');

try {
  execFileSync(browser, [...flags, url], { stdio: 'ignore', timeout: 60000 });
} catch (e) {
  // 无头截图常常以非 0 退出，但图片已生成
}
if (!fs.existsSync(out)) {
  console.error('截图失败：没有生成文件');
  process.exit(1);
}
const kb = (fs.statSync(out).size / 1024).toFixed(0);
console.log(`ok ${out} (${kb} KB)`);
