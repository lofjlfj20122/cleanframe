/**
 * verify-apk.mjs — 装机前自检：确认 APK 里的内置页面一定能被 AssetManager 找到
 *
 * 检查项（每一条都对应真机上真实失败过的问题）：
 *   1. 条目名必须是正斜杠（aapt2 -A 在 Windows 上会写反斜杠，导致必现白屏）
 *   2. assets/www/index.html 必须存在，且能被 getAssets().open() 的语义取到
 *   3. 页面引用的每个子资源都必须存在（app.js / core.web.js / styles.css / 图标）
 *   4. resources.arsc 必须未压缩，且整体 4 字节对齐（否则 Android 拒绝安装或运行异常）
 *   5. 签名有效（v1/v2/v3）
 *
 * 用法：node scripts/verify-apk.mjs [apk路径]
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readEntries, readEntryData } from './zipkit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

/**
 * 找要检查的 APK：优先用命令行参数，否则取 apk/ 里最新的那个。
 * 之前这里写死了 1.0.0，换个版本就报"找不到 APK"。
 */
function pickApk() {
  const given = process.argv[2];
  if (given) return path.resolve(given);
  const dir = path.join(root, 'apk');
  if (!fs.existsSync(dir)) return path.join(dir, '净帧-最新.apk');
  const list = fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.apk'))
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  return path.join(dir, list[0] ? list[0].f : '净帧-最新.apk');
}

const apk = pickApk();

const SDK = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || 'E:\\android-sdk';
const JDK = process.env.JAVA_HOME || 'E:\\android-sdk\\jdk\\jdk-17.0.21.1+2';
const BT = path.join(SDK, 'build-tools', '34.0.0');

let pass = 0;
let fail = 0;

function ok(name, detail) {
  pass += 1;
  console.log(`  ✔ ${name}${detail ? '  (' + detail + ')' : ''}`);
}

function bad(name, detail) {
  fail += 1;
  console.log(`  ✘ ${name}${detail ? '  (' + detail + ')' : ''}`);
}

if (!fs.existsSync(apk)) {
  console.error(`找不到 APK：${apk}`);
  process.exit(1);
}

const buf = fs.readFileSync(apk);
const entries = readEntries(buf);
const names = entries.map((e) => e.name);
const byName = new Map(entries.map((e) => [e.name, e]));
const kb = (buf.length / 1024).toFixed(1);

console.log('\n  净帧 · 装机前自检');
console.log('  ─────────────────────────────────────────');
console.log(`  ${apk}  (${kb} KB, ${entries.length} 个条目)\n`);

/* 1. 正斜杠 */

const backslash = names.filter((n) => n.includes('\\'));
if (backslash.length === 0) ok('所有条目使用正斜杠', `${names.length} 项`);
else bad('存在反斜杠条目（真机必然白屏）', backslash[0]);

/* 2. 入口页 */

const ENTRY = 'assets/www/index.html';
if (byName.has(ENTRY)) ok('入口页存在', ENTRY);
else {
  bad('入口页缺失', ENTRY);
  console.log('     实际 assets：', names.filter((n) => n.startsWith('assets')).slice(0, 10).join(', ') || '(无)');
}

/* 3. 子资源（真机读 assets 是按精确路径查表，少一个就白屏/无样式） */

const html = byName.has(ENTRY) ? readEntryData(buf, byName.get(ENTRY)).toString('utf8') : '';
const refs = new Set();
for (const m of html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) refs.add(m[1]);
refs.add('manifest.webmanifest');

const missing = [...refs].filter((r) => !byName.has(`assets/www/${r}`));
if (!missing.length) ok('页面引用的子资源齐全', `${refs.size} 个`);
else bad('缺少子资源', missing.join(', '));

/* 4. 内容正确性（确认不是空文件 / 编码错乱） */

for (const f of ['index.html', 'app.js', 'core.web.js', 'styles.css']) {
  const e = byName.get(`assets/www/${f}`);
  if (!e) {
    bad(`无法读取 ${f}`);
    continue;
  }
  const text = readEntryData(buf, e).toString('utf8');
  if (!text.length) bad(`${f} 是空文件`);
  else if (text.includes('\uFFFD')) bad(`${f} 编码损坏`);
  else ok(`${f} 内容正常`, `${(text.length / 1024).toFixed(1)} KB`);
}

/* 5. resources.arsc 未压缩 + 对齐 */

const arsc = byName.get('resources.arsc');
if (!arsc) bad('缺少 resources.arsc');
else if (arsc.method !== 0) bad('resources.arsc 被压缩了（Android 要求 stored）', 'method=' + arsc.method);
else ok('resources.arsc 未压缩', 'stored');

const zipalign = path.join(BT, process.platform === 'win32' ? 'zipalign.exe' : 'zipalign');
if (fs.existsSync(zipalign)) {
  try {
    execFileSync(zipalign, ['-c', '4', apk], { stdio: 'pipe' });
    ok('4 字节对齐');
  } catch {
    bad('未通过 zipalign 校验');
  }
}

/* 6. 签名 */

const apksigner = path.join(BT, process.platform === 'win32' ? 'apksigner.bat' : 'apksigner');
if (fs.existsSync(apksigner)) {
  try {
    const out = String(
      execFileSync(process.platform === 'win32' ? 'cmd.exe' : apksigner,
        process.platform === 'win32' ? ['/c', apksigner, 'verify', '--verbose', apk] : ['verify', '--verbose', apk],
        { encoding: 'utf8', env: { ...process.env, JAVA_HOME: JDK } }),
    );
    const v1 = /v1 scheme \(JAR signing\): true/.test(out);
    const v2 = /v2 scheme \(APK Signature Scheme v2\): true/.test(out);
    if (v1 && v2) ok('签名有效', 'v1 + v2');
    else bad('签名校验未通过', out.split('\n')[0]);
  } catch (e) {
    bad('签名校验失败', String(e.stdout || e.message).slice(0, 80));
  }
}

/* 结果 */

console.log('\n  ─────────────────────────────────────────');
console.log(`  通过 ${pass} 项，失败 ${fail} 项\n`);
if (fail > 0) {
  console.log('  ✘ 这个包别装，先修上面的问题。\n');
  process.exit(1);
}
