# 净帧 · 技术手册

> 写给两类读者：**以后接手的人**，和**以后接手这个仓库的 AI**。
> 源码本身是最终事实，但这份文档记录的是「为什么这么写」和「哪些地方踩过坑」——那些从代码里看不出来的东西。

---

## 0. 三十秒速览

| 项 | 值 |
|---|---|
| 包名 | `com.cleanframe.app` |
| 当前版本 | 1.0.2（versionCode 3） |
| 仓库 | https://github.com/lofjlfj20122/cleanframe |
| 安装包 | 约 207 KB |
| 最低系统 | Android 6.0（minSdk 23），target 34 |
| 语言 | Java 8（无 Gradle）+ 原生 HTML/CSS/JS（无框架） |
| 支持平台 | 抖音、快手（视频 + 图集） |
| 构建耗时 | 约 2 秒（aapt2 → javac → d8 → zipalign → apksigner） |
| 测试 | 91 项 JVM 断言 + 10 套界面回归 |

常用命令：

```bat
node scripts\test-java.mjs                                        :: 跑全部 JVM 测试
node scripts\build-apk.mjs --version 1.0.3 --code 4               :: 打包
node scripts\verify-apk.mjs                                       :: 装前自检（10 项）
```

---

## 1. 这个项目是什么 / 不是什么

**是**：一个把抖音/快手的分享链接，变成无水印视频或原图的**本地工具**。
解析在手机上完成，没有服务器，没有账号，没有广告。

**不是**：

- 不是「去水印」的像素修复工具。我们拿的是平台**本来就提供**的无水印源，
  不能把已经烧进画面的水印抹掉。这是能力边界，不是缺陷。
- 不是多平台工具。只有抖音和快手，加一个平台要重写一个解析器。
- 不是长期承诺。个人项目，平台改版就可能失效。

---

## 2. 整体结构

三层，边界很清楚：

```
┌─────────────────────────────────────────────┐
│  WebView 里的前端（web/）                     │
│  index.html + styles.css + app.js + core.web.js │
│  纯 DOM 操作，无框架                           │
└───────────────┬─────────────────────────────┘
                │  ① JavaScriptInterface（同进程调用）
                │  ② HTTP 到 127.0.0.1:随机端口（同源）
┌───────────────┴─────────────────────────────┐
│  Android 原生（java/com/cleanframe/app/）      │
│                                               │
│  MainActivity   WebView 外壳 / 下载 / JS 桥    │
│  DouyinParser   抖音解析（纯 Java，无 Android） │
│  KuaishouParser 快手解析（纯 Java，无 Android） │
│  MediaProxy     本地 HTTP 服务（纯 Java）       │
│  WebAssets      资源路径规范化（纯 Java）       │
└───────────────┬─────────────────────────────┘
                │  HTTPS
┌───────────────┴─────────────────────────────┐
│  抖音 / 快手 CDN                              │
└─────────────────────────────────────────────┘
```

**关键设计**：`DouyinParser` / `KuaishouParser` / `MediaProxy` / `WebAssets` **完全不依赖 Android**。
所以它们能在电脑 JVM 上直接跑测试 —— 这就是能在没有真机的情况下验证 91 项断言的原因。
改这四个文件时，请保持这个性质：不要引入 `android.*` 的 import。

**两套前端代码的分工**：
- `web/core.web.js` 是给浏览器用的 IIFE 版工具函数（`window.CF`）
- `web/core.mjs` 是给 Node 服务端用的 ES Module 版
- 两者逻辑重复，**改一边要记得改另一边**（这是已知的技术债，见第 8 节）

---

## 3. 目录与文件职责

```
cleanframe/
├─ web/                         前端（App 与浏览器共用同一份）
│  ├─ index.html                页面骨架，含设置页 <div id="settingsPage">
│  ├─ styles.css                全部样式，CSS 变量做主题
│  ├─ app.js                    全部逻辑（约 1700 行，单文件 IIFE）
│  ├─ core.web.js               浏览器版工具函数，挂到 window.CF
│  ├─ core.mjs                  服务端版工具函数（ES Module）
│  ├─ manifest.webmanifest      PWA 清单
│  └─ icon-*.png / icon.svg     图标
│
├─ server/server.mjs            零依赖本地 HTTP 服务（浏览器用法）
│
├─ scripts/
│  ├─ build-apk.mjs             一键打包 APK（核心脚本）
│  ├─ zipkit.mjs                自己读写 zip（绕过 aapt2 的路径 bug，见 8.1）
│  ├─ verify-apk.mjs            装前自检：路径/对齐/签名等 10 项
│  ├─ test-java.mjs             JVM 测试统一入口
│  ├─ publish.ps1               一键发布到 GitHub（首次用）
│  ├─ simulate-lookup.mjs       模拟 AssetManager 查表
│  ├─ cli.mjs                   命令行下载
│  └─ start-server.bat          启动本地服务
│
├─ android/app/src/main/
│  ├─ java/com/cleanframe/app/
│  │  ├─ MainActivity.java      约 1200 行，WebView 外壳 + 下载 + JS 桥 + 取数 WebView
│  │  ├─ DouyinParser.java      抖音解析（两条链路）
│  │  ├─ KuaishouParser.java    快手解析
│  │  ├─ MediaProxy.java        本地同源 HTTP 服务（页面资源 + 媒体反代）
│  │  └─ WebAssets.java         资源路径规范化 + 目录穿越防护
│  ├─ assets/www/               打包时由 web/ 同步而来（不要手改）
│  ├─ assets/                   同上，另一份副本（极少数机型兜底）
│  └─ res/                      图标、主题
│
├─ tools/
│  ├─ SecurityTest.java         43 项：路径穿越 / 白名单 / 文件名 / 头注入
│  ├─ SelfTest.java             21 项：链接 / 资源 / 直链 / 真实联网解析
│  ├─ DetailTest.java           15 项：浏览器取数链路（用 fixtures 里的真实 JSON）
│  ├─ NoteTest.java              2 项：图文作品
│  ├─ MatrixTest.java            4 项：平台 × 类型 四组合
│  ├─ ProxyTest.java             6 项：同源代理 / Range / token
│  ├─ lib/json.jar              JVM 上的 org.json 实现（android.jar 里是空桩）
│  ├─ fixtures/                 真实抓取的响应样本
│  └─ shot/                     puppeteer 界面回归（见第 11 节）
│
├─ docs/                        README 用的截图
├─ apk/                         构建产物（*.apk / *.keystore 不进 git）
└─ tmp/                         构建中间产物（整个目录不进 git）
```

---

## 4. 解析链路（技术核心）

### 4.1 抖音：快路（默认走这条）

```
输入文本
  → DouyinParser.firstLink()        抠出第一条链接
  → resolve()                       短链只读 302 的 Location，不下载整页
  → ensureTtwid()                   匿名注册 ttwid，缓存 30 分钟
  → GET iesdouyin.com/share/{video|note|slides}/{id}/
  → 从 HTML 里取 window._ROUTER_DATA → videoInfoRes.item_list[0]
  → normalize()                     整理成前端结构
```

**实测 0.7~1.5 秒。**

有三个必须同时对上的条件，缺一不可（这是本仓库最大的坑，见 8.2）：

| 条件 | 正确值 | 错了会怎样 |
|---|---|---|
| `aid` | `6383` | 分享页不返回 `videoInfoRes` |
| `service` | `www.douyin.com` | 同上 |
| UA | 移动端（iPhone/Android） | 返回空壳页 |

### 4.2 抖音：兜底路（快路失败时）

```
MainActivity.grabDouyinDetail(id)
  → 隐藏 WebView 打开 douyin.com/hot
  → 注入脚本包一层 XMLHttpRequest，截 aweme/v1/web/aweme/detail/ 的响应
  → JS 桥 GrabBridge.onDouyinJson() 回传 JSON
  → DouyinParser.parseFromDetailJson()
```

**为什么要这条路**：抖音的服务端接口对直连读者一律 403，只有真实浏览器会话里、
页面自己发出的请求（带 `a_bogus` 签名）才拿得到数据。

**为什么用 `/hot` 而不是首页**：实测签名脚本可用时间 `/hot` 1410ms < `/discover` 1623ms
< `/user/self` 3147ms < 完整首页。`/hot` 是最轻的能带出签名脚本的页面。

**缓存**：按作品 id 缓存最近 6 份 JSON，重复解析同一部不再发请求。

### 4.3 快手

```
v.kuaishou.com/xxx → 302 → /fw/photo/<id>
  → 页面 window.INIT_STATE 是字符串化 JSON（不是标准 JSON）
  → 按字段名正则取值，不做整体 JSON.parse
  → 视频：mainMvUrls[].url
  → 图集：atlas.list[]（相对路径）+ atlas.cdn（域名）
```

快手直链带签名和时效，**不能改 `ratio` 参数**，所以只提供原始清晰度。

### 4.4 选哪条路的决策

`MainActivity.Bridge.resolve()`：

```java
if (快手链接) return KuaishouParser.parse();
String fast = DouyinParser.parse();              // 先试快路
if (fast 成功) return fast;
String detail = grabDouyinDetail(awemeId);       // 再试兜底
if (detail 成功) return parseFromDetailJson(detail);
return fast;                                     // 都失败就把快路的错误给用户
```

---

## 5. 媒体链路（MediaProxy）

**为什么需要它**：页面直连 CDN 会被 Chromium 的 ORB 拦掉
（症状：封面正常、时长 0:00、点播放没反应）。同源之后就没这个问题。

```
WebView 页面 (http://127.0.0.1:随机端口/<token>/index.html)
   │
   ├─ /<token>/index.html    → 从 assets 读文件（safeAssetName 挡目录穿越）
   ├─ /<token>/api/parse     → 调解析器
   └─ /<token>/api/stream?v= → 反代 CDN，转发 Range
```

设计要点：

- **只绑 `127.0.0.1`**，不监听局域网
- **路径带 128 位随机 token**，每次启动重生成
- **域名白名单**，只允许平台自家 CDN，不做开放代理
- **转发 Range**，所以视频不用下载完就能拖进度条

---

## 6. 前端结构

### 6.1 状态

没有框架、没有 store。几个模块级的普通对象：

| 变量 | 作用 |
|---|---|
| `state.busy` | 解析中，防重复提交 |
| `viewer` | 图片查看器：`{list, index, item, platform, base, origin, animating, chrome, nodes}` |
| `zoom` | 图片缩放：`{scale, x, y}` |
| `fullPlayer` / `playerHome` | 全屏播放时的 video 元素与它原来的位置 |

### 6.2 图片查看器手势（状态机）

`bindViewerGestures()` 一次只跑一种模式：

| 模式 | 触发条件 | 行为 |
|---|---|---|
| `''` | 位移 < 6px | 还没定，等位移够了再判 |
| `pan` | 已放大 + 拖动 | 平移图片，越界只跟手 28%，抬手回弹 |
| `swipe` | 未放大 + 横向 | 翻页，带速度判定 |
| `dismiss` | 未放大 + 下拉 | 跟随手指缩小+透明，超过阈值关闭 |
| `pinch` | 两指 | 以双指中点为锚点缩放 |
| 轻点 | 位移 < 10px | 判双击；否则延时 300ms 切换界面控件 |

**单击不是关闭**，是收起界面控件。关闭靠下滑或右上角 ×。
这是刻意跟系统相册对齐的 —— 早期版本「点一下关闭」和双击缩放直接打架，
双击第二下经常被判成关闭。

### 6.3 全屏播放

**把卡片里那个 `<video>` 元素搬进全屏容器，再搬回来**，不是新建。
移动 DOM 节点时浏览器保留播放状态，所以进度/暂停/清晰度天然延续，不需要同步代码。

---

## 7. 不变量（改代码前必读）

违反下面任何一条，都会立刻出可见的 bug。

1. **`DouyinParser` / `KuaishouParser` / `MediaProxy` / `WebAssets` 不得 import `android.*`**
   否则 JVM 测试全部跑不了。

2. **JVM 测试的 classpath 里 `tools/lib/json.jar` 必须排在 `android.jar` 前面**
   `android.jar` 里的 `org.json` 是空桩，调用直接抛 `RuntimeException: Stub!`。

3. **`web/` 改动后要重新打包才会进 APK**
   `build-apk.mjs` 会把 `web/*` 同步到 `assets/www/` 和 `assets/`，
   **不要手改 `assets/` 下的文件**，会被覆盖。

4. **`--code`（versionCode）必须递增**
   否则 Android 认为不是新版本，装不上。

5. **`--safe-top` / `--safe-bottom` 注入的是 dp（CSS px），不是物理像素**
   Insets 拿到的是物理像素，必须除以 `DisplayMetrics.density`。

6. **保存只接受 `MediaProxy.allowed()` 白名单内的地址**
   JS 桥 `CleanFrame.save()` 是页面能直接调到的入口，原生侧必须再校验一次。

7. **全屏播放不能新建 `<video>` 元素**（见 6.3）。

8. **弹层 z-index 必须大于被盖住的层**
   现有层级：`.sheet` 95 > `.dialog-layer` 90 > `.viewer` 80 > `.player-full` 70
   > `.page`（设置页）60 > 主页面。

---

## 8. 踩过的坑（症状 → 根因 → 修法）

### 8.1 装到手机上白屏，`not found: index.html`

- **根因**：aapt2 的 `-A` 参数在 Windows 上把 assets 条目名写成 `assets\www\app.js`（反斜杠），
  而 Android 的 AssetManager 只认正斜杠。
- **修法**：`build-apk.mjs` 不传 `-A`，改用 `scripts/zipkit.mjs` 自己往 zip 里写正斜杠路径。
- **别再犯**：不要为了省事把 `-A` 加回去。

### 8.2 抖音解析"全挂了"，分享页没有 `videoInfoRes`

- **症状**：SelfTest 联网解析失败，看起来像平台把接口关了。
- **根因**：注册 `ttwid` 时写的是 `aid=1768` + `service=www.ixigua.com`（**西瓜视频**）。
  cookie 归属错了，抖音分享页就不给数据。
- **修法**：改成 `aid=6383` + `service=www.douyin.com`。
- **教训**：平台"接口失效"这种结论不要只测一次就下。少试一个参数会绕很远的路。
  同一个 bug 当时还存在于 `server/server.mjs`，两处都要改。

### 8.3 顶部凭空多出一大块空白

- **症状**：设置页标题离状态栏很远，1080p 机型特别明显。
- **根因**：`insets.getInsets().top` 是**物理像素**，直接当 CSS `px` 注进去了。
  WebView 里 1 CSS px = 1dp，3 倍屏上放大了 3 倍。
- **修法**：`Math.round(statusBar / density)`。
- **验证**：`tools/shot/ui-topgap.mjs` 模拟 4 种屏幕密度。

### 8.4 点全屏从头重放

- **症状**：卡片里播到一半点全屏，视频从 0 开始。
- **根因**：`openPlayer` 里 `v.src = src; v.play()`，新建了一个元素。
- **修法**：搬移同一个 `<video>` 元素（见 6.3）。
- **验证**：`tools/shot/ui-player.mjs`。

### 8.5 WebView 里视频的原生全屏按钮点了没反应

- **根因**：没实现 `WebChromeClient.onShowCustomView` / `onHideCustomView`。
- **修法**：两个回调都实现（见 `MainActivity`），并在 `onBackPressed` 里优先退出全屏。
- **补充**：`controlsList="nofullscreen"` 在部分 WebView 版本不生效，不能只靠它。

### 8.6 设置页里的"使用说明"点不开

- **根因**：`.sheet` 的 z-index 是 50，设置页 `.page` 是 60，
  说明面板被设置页盖住了 —— 点下去其实执行了，只是看不见。
- **修法**：`.sheet` 提到 95。
- **教训**：加弹层前先看清楚现有层级（见第 7 节第 8 条）。

### 8.7 双击缩放结果退出了预览

- **根因**：早期用 `click` 关闭预览，而双击的第二下也是一个 click。
- **修法**：不用 `click` 关闭，改成"单击切换界面控件、下滑关闭"。
- **教训**：用手势做关闭时，不要和双击共用同一个事件。

### 8.8 图集批量保存只存了一张

- **根因**：同一个按钮上挂了两个 handler（单张 + 批量），
  第一个 handler 把按钮设成 `disabled`，第二个就被自己的守卫挡掉了。
- **修法**：按 `images.length` 互斥绑定。
- **验证**：`tools/shot/ui-save.mjs`。

### 8.9 版本号永远显示错的数

- **根因**：`CF.appInfo()` 用的是 `core.web.js` 里硬编码的常量，
  把原生返回的真实 versionName 盖掉了。
- **修法**：`currentVersion()` 优先问原生 `CleanFrame.appInfo()`（读安装包的 `versionName`）。

### 8.10 已知技术债（还没还）

- `web/core.mjs` 与 `web/core.web.js` 是同一套逻辑的两份实现，改一边要手动同步另一边。
- `web/app.js` 约 1700 行单文件，没有拆模块。
- 抖快的 HTML 解析都是正则/字符串查找，平台改结构就要改代码。
- 没有后台自动更新（APK 限制，只能「检查更新 + 引导下载」）。

---

## 9. 日常操作

### 9.1 改文案 / 改设置页

1. 改 `web/index.html` 或 `web/app.js`
2. `node scripts\build-apk.mjs`（版本号不变也行，只是本地验证）
3. `node scripts\shot\ui-verify.mjs` 看截图

### 9.2 发新版本（三步）

```bat
:: 1. 打包，版本号和 code 都要加
node scripts\build-apk.mjs --version 1.0.3 --code 4

:: 2. 自检
node scripts\verify-apk.mjs

:: 3. 提交 + 推送 + 发 Release
git add -A
git commit -m "1.0.3：改了什么"
git push
gh release create v1.0.3 tmp/rel/cleanframe-1.0.3.apk --title "净帧 1.0.3" --notes "改了什么"
```

发 Release 前要先准备 ASCII 文件名的副本（中文名会被控制台编码吞掉）：

```bat
copy "apk\净帧-1.0.3.apk" "tmp\rel\cleanframe-1.0.3.apk"
copy "apk\使用说明.txt"   "tmp\rel\manual-zh.txt"
```

### 9.3 签名密钥

`apk/cleanframe.keystore`（口令均为 `cleanframe`）**不进 git**，只在你本机。

**这是给已安装用户发升级的唯一凭证。丢了就只能让所有人卸载重装。**
请自行备份到网盘或 U 盘。

---

## 10. 常见需求怎么做

| 需求 | 改哪里 | 注意 |
|---|---|---|
| 加一个新平台 | 新建 `XxxParser.java`，在 `Bridge.resolve()` 里加分支 | 解析器必须不依赖 `android.*`，才能进 JVM 测试 |
| 改接口地址 | `DouyinParser` / `KuaishouParser` | 改完必须跑 `test-java.mjs` 的真实联网用例 |
| 改界面配色 | `web/styles.css` 顶部的 CSS 变量 | 三个主题（light/dark/black）都要看一眼 |
| 改设置页结构 | `web/index.html` 的 `#settingsPage` | 新的分组要跟 `.group` / `.choices` / `.choice` 结构一致 |
| 改下载目录 | `MainActivity.enqueueDownload()` 的 `Environment.DIRECTORY_*` | 要选相册能扫到的目录（MOVIES / PICTURES） |
| 换包名 / 换签名 | `AndroidManifest.xml` + 删掉旧 keystore | 老用户必须卸载重装 |
| 加新测试 | `tools/XxxTest.java` + 加进 `scripts/test-java.mjs` 的 `SUITES` | 每个测试要有 `通过 N 项，失败 0 项` 的收尾行 |

---

## 11. 测试体系

### 11.1 JVM 测试（91 项，不需要手机）

```bat
node scripts\test-java.mjs            :: 全部
node scripts\test-java.mjs SelfTest   :: 单个
```

| 套件 | 项数 | 覆盖 |
|---|---|---|
| `SecurityTest` | 43 | 路径穿越、反代白名单、文件名清洗、头注入、token 强度 |
| `SelfTest` | 21 | 链接识别、资源映射、直链生成、真实联网解析 |
| `DetailTest` | 15 | 浏览器取数链路（用 `tools/fixtures/` 里真实抓的 JSON） |
| `ProxyTest` | 6 | 同源代理、Range、token、白名单 |
| `MatrixTest` | 4 | 平台 × 类型四组合 |
| `NoteTest` | 2 | 图文作品 |

### 11.2 界面回归（puppeteer + 真实 Edge）

需要先打包，脚本直接读 APK 里的资源，**测的就是实际发布的东西**。

```bat
node tools\shot\final-check.mjs    :: 四种内容组合渲染、横向溢出
node tools\shot\ui-check2.mjs      :: 预览手势、设置页、确认框
node tools\shot\ui-player.mjs      :: 全屏播放要接着放
node tools\shot\ui-save.mjs        :: 保存进度与失败处理
node tools\shot\ui-zoom.mjs        :: 缩放、回弹、切图重置
node tools\shot\ui-topgap.mjs      :: 四种屏幕密度的顶部安全区
node tools\shot\ui-update.mjs      :: 检查更新三种结果
node tools\shot\ui-verify.mjs      :: 开关配色、帮助面板层级、解析进度
node tools\shot\ui-anim.mjs        :: 入场/收起动画、跟手拖动
node tools\shot\ui-interact.mjs    :: 设置二级页、主题切换、快手视频可播
```

**写界面对测试时注意**：puppeteer 里派发的 `PointerEvent` 和真实触摸有差别，
优先用 CDP 的 `Input.dispatchTouchEvent`（`ui-check2.mjs` 里有封装）。

---

## 12. 发布流程（首次 / 重置）

```bat
:: 1. 装工具
winget install --id Git.Git -e
winget install --id GitHub.cli -e

:: 2. 登录（新开一个 PowerShell 窗口）
gh auth login --web

:: 3. 仓库已存在的话，直接推
cd E:\deepseek\cleanframe
git push

:: 4. 发 Release
copy "apk\净帧-1.0.3.apk" "tmp\rel\cleanframe-1.0.3.apk"
gh release create v1.0.3 "tmp/rel/cleanframe-1.0.3.apk" --title "净帧 1.0.3" --notes "..."
```

仓库设置现状：**Issues 关闭**（避免变成客服），**Discussions 开启**（收反馈）。

---

## 13. 给 AI 的协作指南

以后要接着改这个项目，把下面这段连同需求一起发给 AI，能省掉大量来回：

> 这是一个 Android + WebView 的本地工具，代码在 `E:\deepseek\cleanframe`。
> 请先读 `HANDBOOK.md` 的第 2、4、7 节，再动手。
>
> 约束：
> 1. `DouyinParser` / `KuaishouParser` / `MediaProxy` / `WebAssets` 不得 import `android.*`
> 2. 改完必须跑 `node scripts\test-java.mjs`，91 项不能掉
> 3. 改了 `web/` 要重新打包，界面测试读的是 APK 里的资源
> 4. 发版时 `--code` 必须递增
> 5. 不要用 `click` 触发关闭类操作（会和双击冲突）
>
> 我的需求是：……

**给 AI 的信息优先级**（从有用到没用）：

1. **具体现象**：「点全屏从头重放」>「播放器有问题」
2. **复现步骤**：「先播到 10 秒，再点全屏」
3. **哪台机器 / 什么系统**：「Android 13，小米」
4. **报错原文**（如果有）

**最没用的是**：「优化一下」「做得好看点」——这类需求 AI 只能猜。

**一个高效模式**：让 AI 先写测试再改代码。本仓库的 `ui-player.mjs`、`ui-save.mjs`
都是先复现 bug 再修的，bug 修没修好是测试说了算，不靠感觉。

---

## 14. 复用到新项目

这套东西的骨架可以复用，做一个新的小工具大概只需要改三处：

| 要改的 | 说明 |
|---|---|
| 解析器 | 换成你要抓的站点，保持"纯 Java 无 Android 依赖" |
| `web/` | 界面照抄骨架，改文案和配色变量 |
| 包名 / 图标 / 版本 | `AndroidManifest.xml` + `res/` |

**值得原样保留的部分**：

- `scripts/build-apk.mjs` + `zipkit.mjs` —— 无 Gradle 打包，2 秒出包，还绕过了 aapt2 的路径 bug
- `MediaProxy` —— 同源代理 + Range 转发，播放器不卡的前提
- `WebAssets` —— 资源路径规范化，顺手挡了目录穿越
- `SecurityTest` —— 换个解析器也能直接用（白名单和路径那块逻辑是通用的）
- 三层测试结构（JVM 逻辑 / 界面回归 / APK 自检）

**每次都要重新想的部分**：

- ttwid / 签名 这类平台特定的凭证机制
- 资源的目录归属（下载到哪儿用户才找得到）
- 分类能力边界（这个工具**不做什么**）

---

## 15. 名词对照

| 词 | 意思 |
|---|---|
| 快路 | 抖音的分享页 SSR 链路，3 次往返，0.7~1.5 秒 |
| 兜底路 | 隐藏 WebView 跑页面 JS 截 XHR，3~5 秒 |
| ORB | Chromium 的跨域资源拦截，症状是封面正常但视频放不了 |
| ttwid | 字节的匿名访问凭证，有 aid 归属问题（见 8.2） |
| a_bogus | 抖音页面 JS 生成的请求签名，服务端直连拿不到 |
| 同源 | 页面和媒体都走 `127.0.0.1` 同一个 origin |
