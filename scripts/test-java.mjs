/**
 * test-java.mjs — 跑全部 JVM 测试（不需要手机，也不需要 Gradle）
 *
 * 用法：
 *   node scripts/test-java.mjs
 *   node scripts/test-java.mjs SelfTest      # 只跑一个
 *
 * 会自己找 JDK / android.jar / json.jar，找不到会明确告诉缺哪个。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exe = (p) => (process.platform === 'win32' ? p + '.exe' : p);

const SDK = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || 'E:\\android-sdk';
const JDK = process.env.JAVA_HOME || path.join(SDK, 'jdk', 'jdk-17.0.21.1+2');
const ANDROID_JAR = path.join(SDK, 'platforms', 'android-34', 'android.jar');
const JSON_JAR = path.join(root, 'tools', 'lib', 'json.jar');
const OUT = path.join(root, 'tmp', 'jtest');

const SUITES = ['SecurityTest', 'SelfTest', 'DetailTest', 'NoteTest', 'MatrixTest', 'ProxyTest'];

function die(msg) {
  console.error('\n  [x] ' + msg + '\n');
  process.exit(1);
}

if (!fs.existsSync(path.join(JDK, 'bin', exe('javac')))) {
  die('找不到 javac。设置 JAVA_HOME，或安装 JDK 17（默认找 ' + JDK + '）');
}
if (!fs.existsSync(ANDROID_JAR)) die('找不到 android.jar，需要 platform android-34：' + ANDROID_JAR);
if (!fs.existsSync(JSON_JAR)) die('找不到 tools/lib/json.jar（JVM 上的 org.json 实现）');

const appSrc = path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'cleanframe', 'app');
const sources = fs
  .readdirSync(appSrc)
  .filter((f) => f.endsWith('.java'))
  .map((f) => path.join(appSrc, f));

const only = process.argv[2];
const tests = (only ? [only] : SUITES).map((n) => path.join(root, 'tools', n + '.java'));
for (const t of tests) if (!fs.existsSync(t)) die('找不到测试文件：' + t);

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// 顺序很重要：json.jar 必须排在 android.jar 前面。
// android.jar 里的 org.json 是空桩（调用直接抛 RuntimeException: Stub!），
// 排在前面就永远拿不到真正的实现。
const cp = [JSON_JAR, ANDROID_JAR].join(path.delimiter);

console.log('\n  净帧 · JVM 测试');
console.log('  ─────────────────────────────');
console.log('  JDK  ' + JDK);
console.log('  SDK  ' + SDK);
console.log('');

/* 编译 */
const argsFile = path.join(OUT, 'sources.txt');
fs.writeFileSync(argsFile, [...sources, ...tests].map((s) => '"' + s.replace(/\\/g, '/') + '"').join('\r\n'), 'utf8');
try {
  execFileSync(path.join(JDK, 'bin', exe('javac')), [
    '-encoding', 'UTF-8', '-nowarn', '-cp', cp, '-d', OUT, '@' + argsFile,
  ]);
} catch (e) {
  process.stdout.write(e.stdout ? e.stdout.toString('utf8') : '');
  process.stderr.write(e.stderr ? e.stderr.toString('utf8') : '');
  die('javac 编译失败');
}
console.log('  · 编译通过\n');

/* 逐个跑 */
let failed = 0;
for (const t of tests) {
  const name = path.basename(t, '.java');
  console.log('  === ' + name + ' ===');
  try {
    const out = execFileSync(
      path.join(JDK, 'bin', exe('java')),
      ['-Dfile.encoding=UTF-8', '-cp', OUT + path.delimiter + cp, 'com.cleanframe.app.' + name],
      { encoding: 'utf8' },
    );
    process.stdout.write(
      out
        .split('\n')
        .filter((l) => /通过 |✘|失败/.test(l))
        .map((l) => '  ' + l.trim())
        .join('\n') + '\n',
    );
  } catch (e) {
    failed++;
    const text = (e.stdout || '') + (e.stderr || '');
    process.stdout.write(
      text
        .split('\n')
        .filter((l) => /通过 |✘|失败/.test(l))
        .map((l) => '  ' + l.trim())
        .join('\n') + '\n',
    );
    console.log('  [x] ' + name + ' 有失败');
  }
  console.log('');
}

console.log('  ─────────────────────────────');
if (failed) {
  console.log('  [x] ' + failed + ' 个套件失败\n');
  process.exit(1);
}
console.log('  [ok] 全部通过\n');
