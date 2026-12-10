/**
 * build-apk.mjs — 直接调用 aapt2 / javac / d8 / zipalign / apksigner 打包 APK
 * 不依赖 Gradle，冷打包约 10 秒。
 *
 * 用法：
 *   node scripts/build-apk.mjs             # 打包并签名
 *   node scripts/build-apk.mjs --version 1.0.1
 *
 * 需要：
 *   JDK 17        环境变量 JAVA_HOME 或默认 E:\android-sdk\jdk\jdk-17.0.21.1+2
 *   Android SDK   ANDROID_HOME 或默认 E:\android-sdk（需 platform android-34、build-tools 34.0.0）
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rebuildApk, readEntries } from './zipkit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const proj = path.join(root, 'android', 'app');

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};

const VERSION = arg('version', '1.0.0');
const VERSION_CODE = Number(arg('code', '1'));
const SDK = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || 'E:\\android-sdk';
const JDK = process.env.JAVA_HOME || 'E:\\android-sdk\\jdk\\jdk-17.0.21.1+2';
const BT = path.join(SDK, 'build-tools', '34.0.0');
const ANDROID_JAR = path.join(SDK, 'platforms', 'android-34', 'android.jar');

const outDir = path.join(root, 'apk');
const build = path.join(root, 'tmp', 'build');
const gen = path.join(build, 'gen');
const obj = path.join(build, 'obj');
const dexDir = path.join(build, 'dex');
const compiled = path.join(build, 'compiled');

const exe = (p) => (process.platform === 'win32' ? p + '.exe' : p);

function run(cmd, args, opts = {}) {
  const out = execFileSync(cmd, args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, ...opts });
  return out;
}

function banner(step, msg) {
  console.log(`  [${step}/6] ${msg}`);
}

function fail(msg) {
  console.error('\n  ✗ ' + msg + '\n');
  process.exit(1);
}

/* ------------------------------------------------------------------ */

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

function mkdirp(p) {
  fs.mkdirSync(p, { recursive: true });
}

function walk(dir, filter, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, filter, acc);
    else if (filter(full)) acc.push(full);
  }
  return acc;
}

/* ------------------------------------------------------------------ */

console.log('\n  净帧 · 打包 Android 客户端');
console.log('  ─────────────────────────────────────────');
console.log(`  版本 ${VERSION} (${VERSION_CODE})`);
console.log(`  SDK  ${SDK}`);
console.log(`  JDK  ${JDK}`);
console.log('');

if (!fs.existsSync(ANDROID_JAR)) fail('找不到 android.jar，请先安装 platform android-34');
if (!fs.existsSync(path.join(BT, exe('aapt2')))) fail('找不到 aapt2，请先安装 build-tools 34.0.0');
if (!fs.existsSync(path.join(JDK, 'bin', exe('javac')))) fail('找不到 javac，请检查 JAVA_HOME');

mkdirp(outDir);
mkdirp(build);
rmrf(gen);
rmrf(obj);
rmrf(dexDir);
rmrf(compiled);
for (const d of [gen, obj, dexDir, compiled]) mkdirp(d);

/* 0) 同步网页到 assets ------------------------------------------------ */

const webDir = path.join(root, 'web');
const assetWww = path.join(proj, 'src', 'main', 'assets', 'www');
const assetRoot = path.join(proj, 'src', 'main', 'assets');
mkdirp(assetWww);
for (const f of fs.readdirSync(webDir)) {
  const src = path.join(webDir, f);
  if (!fs.statSync(src).isFile()) continue;
  fs.copyFileSync(src, path.join(assetWww, f));
  // 同时在 assets 根放一份：极少数机型对子目录 assets 读取异常时可作为备用入口，
  // 页面里的 ./ 相对路径在这里同样成立。
  fs.copyFileSync(src, path.join(assetRoot, f));
}
console.log('  · 网页资源已同步到 assets/www（根目录另存一份备用）');

/* 1) aapt2 compile ---------------------------------------------------- */

banner(1, '编译资源 (aapt2 compile)');
const resDir = path.join(proj, 'src', 'main', 'res');
const resZip = path.join(compiled, 'res.zip');
run(path.join(BT, exe('aapt2')), ['compile', '--dir', resDir, '-o', resZip]);

const verDir = path.join(build, 'res', 'values');
mkdirp(verDir);
fs.writeFileSync(
  path.join(verDir, 'version.xml'),
  '<?xml version="1.0" encoding="utf-8"?>\n<resources><string name="cf_version">' + VERSION + '</string></resources>\n',
  'utf8',
);
const verZip = path.join(compiled, 'ver.zip');
run(path.join(BT, exe('aapt2')), ['compile', '--dir', path.join(build, 'res'), '-o', verZip]);

/* 2) aapt2 link ------------------------------------------------------- */

banner(2, '链接资源与清单 (aapt2 link)');
const manifest = path.join(proj, 'src', 'main', 'AndroidManifest.xml');
const assets = path.join(proj, 'src', 'main', 'assets');
const unsigned = path.join(build, 'app-unsigned.apk');
if (fs.existsSync(unsigned)) fs.unlinkSync(unsigned);
// 注意：这里故意不传 -A。
// aapt2 在 Windows 上递归 assets 时会把条目名写成 assets\www\app.js（反斜杠），
// 而 Android AssetManager 只认正斜杠，装到手机上会 404。assets 由第 2.5 步自行写入。
run(path.join(BT, exe('aapt2')), [
  'link',
  '-o', unsigned,
  '-I', ANDROID_JAR,
  '--manifest', manifest,
  '--java', gen,
  '--min-sdk-version', '23',
  '--target-sdk-version', '34',
  '--version-code', String(VERSION_CODE),
  '--version-name', VERSION,
  '--auto-add-overlay',
  resZip,
  verZip,
]);

/* 2.5) 写入 assets（正斜杠路径） -------------------------------------- */

banner('2.5', '打包内置网页 (assets)');
const staged = path.join(build, 'app-staged.apk');
const info = rebuildApk(unsigned, { assetDir: assets, prefix: 'assets', dstApk: staged });
if (!info.assets) fail('assets 没有写进 APK');
fs.copyFileSync(staged, unsigned);
{
  const check = readEntries(fs.readFileSync(unsigned)).filter((e) => e.name.startsWith('assets/'));
  const bad = check.filter((e) => e.name.includes('\\'));
  if (bad.length) fail('assets 里仍有反斜杠路径：' + bad[0].name);
  if (!check.some((e) => e.name === 'assets/www/index.html')) fail('缺少 assets/www/index.html');
  console.log(`  · 写入 ${info.assets} 个资源，路径均为正斜杠`);
}

/* 3) javac ------------------------------------------------------------ */

banner(3, '编译 Java 源码 (javac)');
const javaSrc = path.join(proj, 'src', 'main', 'java');
const sources = [...walk(javaSrc, (f) => f.endsWith('.java')), ...walk(gen, (f) => f.endsWith('.java'))];
const argsFile = path.join(build, 'sources.txt');
fs.writeFileSync(argsFile, sources.map((s) => '"' + s.replace(/\\/g, '/') + '"').join('\r\n'), 'utf8');
try {
  run(path.join(JDK, 'bin', exe('javac')), [
    '-encoding', 'UTF-8',
    '-source', '8',
    '-target', '8',
    '-nowarn',
    '-classpath', ANDROID_JAR,
    '-d', obj,
    '@' + argsFile,
  ]);
} catch (e) {
  process.stdout.write(e.stdout ? e.stdout.toString('utf8') : '');
  process.stderr.write(e.stderr ? e.stderr.toString('utf8') : '');
  fail('javac 编译失败');
}

/* 4) d8 --------------------------------------------------------------- */

banner(4, '转换 dex (d8)');
const classes = walk(obj, (f) => f.endsWith('.class'));
if (!classes.length) fail('没有生成 class 文件');
const d8 = path.join(BT, 'lib', 'd8.jar');
try {
  run(path.join(JDK, 'bin', exe('java')), [
    '-cp', d8,
    'com.android.tools.r8.D8',
    '--lib', ANDROID_JAR,
    '--min-api', '23',
    '--release',
    '--output', dexDir,
    ...classes,
  ]);
} catch (e) {
  process.stdout.write(e.stdout ? e.stdout.toString('utf8') : '');
  process.stderr.write(e.stderr ? e.stderr.toString('utf8') : '');
  fail('d8 转换失败');
}

/* 5) 把 classes.dex 塞进 apk ------------------------------------------ */

banner(5, '写入 classes.dex');
const dex = path.join(dexDir, 'classes.dex');
if (!fs.existsSync(dex)) fail('d8 没有输出 classes.dex');
{
  const finalStage = path.join(build, 'app-dex.apk');
  rebuildApk(unsigned, { assetDir: null, extraFiles: { 'classes.dex': fs.readFileSync(dex) }, dstApk: finalStage });
  fs.copyFileSync(finalStage, unsigned);
}

/* 6) zipalign + apksigner --------------------------------------------- */

banner(6, '对齐并签名 (zipalign / apksigner)');
const aligned = path.join(build, 'app-aligned.apk');
if (fs.existsSync(aligned)) fs.unlinkSync(aligned);
run(path.join(BT, exe('zipalign')), ['-f', '4', unsigned, aligned]);

const keystore = path.join(outDir, 'cleanframe.keystore');
if (!fs.existsSync(keystore)) {
  console.log('  · 首次打包，生成签名密钥');
  run(path.join(JDK, 'bin', exe('keytool')), [
    '-genkeypair', '-keystore', keystore, '-alias', 'cleanframe',
    '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10950',
    '-storepass', 'cleanframe', '-keypass', 'cleanframe',
    '-dname', 'CN=CleanFrame, OU=Personal, O=CleanFrame, L=Local, ST=Local, C=CN',
  ]);
}

const apksigner = path.join(BT, 'apksigner.bat');
const finalApk = path.join(outDir, `净帧-${VERSION}.apk`);
if (fs.existsSync(finalApk)) fs.unlinkSync(finalApk);
const signArgs = [
  'sign',
  '--ks', keystore,
  '--ks-pass', 'pass:cleanframe',
  '--key-pass', 'pass:cleanframe',
  '--min-sdk-version', '23',
  '--out', finalApk,
  aligned,
];
try {
  // .bat 必须经 cmd 调用
  if (process.platform === 'win32') {
    run('cmd.exe', ['/c', apksigner, ...signArgs], { env: { ...process.env, JAVA_HOME: JDK } });
  } else {
    run(apksigner, signArgs, { env: { ...process.env, JAVA_HOME: JDK } });
  }
} catch (e) {
  process.stdout.write(e.stdout ? e.stdout.toString('utf8') : '');
  process.stderr.write(e.stderr ? e.stderr.toString('utf8') : '');
  fail('签名失败');
}

const kb = (fs.statSync(finalApk).size / 1024).toFixed(1);
console.log('');
console.log('  ✔ 打包完成');
console.log(`  ${finalApk}  (${kb} KB)`);
console.log('');
