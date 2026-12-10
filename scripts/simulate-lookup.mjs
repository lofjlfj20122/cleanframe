/**
 * simulate-lookup.mjs — 在电脑上模拟 Android AssetManager 的查表语义
 *
 * 真机上 getAssets().open("www/index.html") 是按条目名做精确匹配，
 * 只要名字差一个斜杠/大小写就白屏。这里把 WebAssets.normalize 的输出
 * 和 APK 里真实的条目名对一遍，确保「URL 路径 → assets 路径 → 命中」这条链是通的。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEntries } from './zipkit.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apk = process.argv[2] || path.join(root, 'apk', '净帧-1.0.0.apk');

// 与 WebAssets.normalize 完全一致的实现（Java 版逻辑照抄，确保两边同源）
function normalize(urlPath) {
  if (urlPath == null) return null;
  let p = String(urlPath).trim();
  const q = p.indexOf('?');
  if (q >= 0) p = p.slice(0, q);
  const h = p.indexOf('#');
  if (h >= 0) p = p.slice(0, h);
  p = p.replace(/^\/+/, '');
  if (p.startsWith('www/')) p = p.slice(4);
  else if (p === 'www') p = '';
  if (!p) return 'index.html';
  if (p.split('/').some((s) => s === '..')) return null;
  while (p.includes('//')) p = p.replace(/\/\//g, '/');
  return p;
}

const names = new Set(readEntries(fs.readFileSync(apk)).map((e) => e.name));

const urls = [
  '/www/index.html',
  '/www/',
  '/www/app.js',
  '/www/core.web.js',
  '/www/styles.css',
  '/www/manifest.webmanifest',
  '/www/icon.svg',
  '/www/icon-192.png',
  '/www/icon-512.png',
];

let bad = 0;
console.log('\n  模拟 AssetManager 查表');
console.log('  ─────────────────────────────────────────');
for (const u of urls) {
  const p = normalize(u);
  const key = 'assets/www/' + p;
  const hit = p != null && names.has(key);
  console.log(`  ${hit ? '✔' : '✘'} ${u.padEnd(26)} -> ${key}`);
  if (!hit) bad += 1;
}

// 目录穿越必须被拒
const evil = normalize('/www/../../etc/passwd');
const blocked = evil === null;
console.log(`  ${blocked ? '✔' : '✘'} 目录穿越被拦截          -> ${evil}`);
if (!blocked) bad += 1;

// 备用入口（MainActivity.ALT_URL）也要能命中
const alt = names.has('assets/index.html') ? 'assets/index.html' : null;
console.log(`  · 备用入口 assets/index.html ${alt ? '存在' : '不存在（走 www/ 主路径即可）'}`);

console.log('  ─────────────────────────────────────────');
console.log(bad === 0 ? '  全部命中，装到手机上能读到页面\n' : `  ${bad} 项未命中，别装\n`);
process.exit(bad === 0 ? 0 : 1);
