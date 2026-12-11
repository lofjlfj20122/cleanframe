# 净帧 · CleanFrame

贴一个抖音或快手的分享链接，拿回**无水印**的视频或原图。

- **无广告、无登录、无账号**，也没有任何服务器在替用户记录什么
- **解析在手机上完成**，链接和内容不经过任何第三方
- **199 KB**，Android 6.0 起，装完就能用

> 想改代码 / 接手维护？先看 [HANDBOOK.md](HANDBOOK.md) —— 里面有架构、数据流、
> 踩过的坑和给 AI 的协作说明。

---

## 先说明这个项目的定位

**这是一个个人自用项目，碰巧做得还算完整，所以放出来。**

- **不保证持续维护**，也不接受功能请求。
- 依赖的抖音 / 快手页面结构随时可能变。真变了，请自行 fork 修改。
- 这里写清楚这些，是不想给任何人错误期待。

如果你需要覆盖更多平台、有人持续维护的项目，见下面「同类项目」。

---

## 能力与边界

**能做：**

| 平台 | 视频 | 图集 / 图文 |
| --- | --- | --- |
| 抖音 | ✅ 最高清档位 | ✅ 逐张原图 |
| 快手 | ✅ 原始清晰度 | ✅ 图集 |

**不能做：**

- 只支持抖音和快手。小红书、B站、视频号、YouTube 都**不支持**。
- 不能「抹掉」已经烧进画面的水印。我们做的是**拿到平台本来就提供的无水印源**，
  不是像素级修复。别人发给你一个带水印的视频，这个工具帮不上。
- 只能解析**公开作品**。私密、好友可见、已删除的会明确报错。

---

## 同类项目

这个品类已经有做得更好的项目，建议先看它们：

- [xingmihai/short-video-parser](https://github.com/xingmihai/short-video-parser) ——
  纯 Kotlin，**14 个平台**，约 0.4 MB，也是零后端。覆盖面远超本项目。
- [coflyn/Mori](https://github.com/coflyn/Mori) —— 16 个平台，本地运行，无账号无追踪。
- [evil0ctal/douyin_tiktok_download_api](https://github.com/evil0ctal/douyin_tiktok_download_api) ——
  自建服务，平台最全，有自动维护的身份池，抗风控能力最强。
- [Alistairccc/media-grab-android](https://github.com/Alistairccc/media-grab-android)、
  [ChenGuoqing1001/tiktok-download](https://github.com/ChenGuoqing1001/tiktok-download) ——
  同样是本地、无广告的安卓工具。

**本项目的差异点只有两个**：

1. **双路降级**：快路（分享页内嵌数据）失效时自动退到真实浏览器会话，不会一挂全挂。
2. **移动端交互做得比较深**：图集手势、应用内视频拖动进度条、批量保存的真实进度。

其余方面，尤其是平台覆盖，本项目明显不如上面几个。

---

## 界面

| 浅色 | 深色 | 纯黑 |
| --- | --- | --- |
| ![浅色](docs/shot-light.png) | ![深色](docs/shot-dark.png) | ![纯黑](docs/shot-black.png) |

| 抖音图文 | 快手视频 | 设置 |
| --- | --- | --- |
| ![图文](docs/shot-note.png) | ![快手](docs/shot-kuaishou.png) | ![设置](docs/shot-settings.png) |

---

## 安装

从仓库的 **Releases** 页面下载 `净帧-x.y.z.apk` 直接装。

不是应用商店的应用，系统会提示「未知来源」，属正常现象。
各品牌（小米 / OPPO / vivo / 华为）的额外拦截处理见 [使用说明](apk/使用说明.txt)。

**关于更新**：APK 做不到后台自动升级（只有应用商店可以）。设置里有「检查更新」，
它会问 GitHub 有没有新版本，有的话引导你去下载页。覆盖安装即可，设置和记录都会保留。

**装前注意**：升级时不需要卸载；但如果换了签名密钥，就必须先卸载。

---

## 构建

**不需要 Gradle、不需要 Android Studio。** 整条链是
`aapt2 → javac → d8 → zipalign → apksigner`，冷打包约 2 秒。

需要 JDK 17 + Android SDK（platform 34、build-tools 34.0.0）：

```bat
set JAVA_HOME=E:\android-sdk\jdk\jdk-17.0.21.1+2
set ANDROID_HOME=E:\android-sdk
node scripts\build-apk.mjs --version 1.0.0 --code 1
```

产物在 `apk/净帧-1.0.0.apk`，用 `apk/cleanframe.keystore` 签名（口令均为 `cleanframe`）。
换自己的签名：删掉该 keystore 再打包即可。

> **打包有个坑，脚本已经绕过了**：aapt2 的 `-A` 参数在 Windows 上会把 assets
> 条目名写成 `assets\www\app.js`（反斜杠），而 Android 的 AssetManager 只认正斜杠，
> 装到手机上必现白屏。所以不传 `-A`，改用 `scripts/zipkit.mjs` 自己写正斜杠路径。

装到手机前先跑自检：

```bat
node scripts\verify-apk.mjs
node scripts\simulate-lookup.mjs
```

---

## 技术要点

### 抖音：两次往返的快路

1. `v.douyin.com/xxx` 302 → **只读 `Location`** 拿作品 id，不下载整页（省约 65KB）。
2. 匿名注册 `ttwid`，缓存 30 分钟。
3. 请求 `iesdouyin.com/share/{video|note}/{id}/`，页面 SSR 里有
   `window._ROUTER_DATA` → `videoInfoRes.item_list[0]`。
4. 视频取 `bit_rate[]` 里**真实分辨率最高**的那档直链；图集取 `images[].url_list`。

实测 **0.7~1.5 秒**。原理与多数同类项目相同。

> **一个非常容易踩的坑**：注册 `ttwid` 时 `aid` 和 `service` 必须对得上。
> 写成 `aid=1768` + `service=www.ixigua.com`（西瓜视频）时，抖音分享页
> **不会返回 `videoInfoRes`**，看起来就像「平台把接口关了」。
> 正确值是 `aid=6383` + `service=www.douyin.com`。
> 另外 **UA 必须是移动端**，桌面 UA 拿到的一律是空壳页。

### 抖音：兜底路

快路失效时，用一个隐藏 WebView 打开 `douyin.com/hot`（签名脚本 1.4 秒就位，
比首页快一倍），在页面上下文里直接 `fetch` `aweme/v1/web/aweme/detail/`。

这条路需要页面 JS 生成的签名（`a_bogus`），所以**必须真浏览器**，
服务端直连一律 403。会话内 fetch 中位数约 0.6 秒，失败才退回整页导航（3~5 秒）。

### 快手

`v.kuaishou.com/xxx` 302 → `/fw/photo/<id>`，数据在 `window.INIT_STATE` 的
字符串化 JSON 里，按字段名取值（不做整体 JSON.parse）。

- 视频：`mainMvUrls[].url`
- 图集：`atlas.list[]` 是**相对路径**，必须拼 `atlas.cdn` 的域名
- 直链带签名与时效，**不能再改 `ratio`**，所以只提供原始清晰度

### 同源代理

页面和媒体都通过内置 `MediaProxy` 在 `127.0.0.1` 上同源提供。
跨域 CDN 直连会被 Chromium 的 ORB 拦截（表现为封面正常、时长 0:00、点不播）。
代理转发 `Range`，所以**视频不用等下载完就能拖动进度条**。

**全屏播放**走的是「把卡片里那个 `<video>` 搬进全屏容器再搬回来」，
不是新建一个元素重放。所以进度、暂停状态、已选清晰度都天然延续，不需要任何同步代码。
（早期版本是新建 + 重新 play，点全屏等于从头再放一遍 —— 那是个 bug。）

另外实现了 `WebChromeClient.onShowCustomView` / `onHideCustomView`：
不实现这两个回调，WebView 里 video 的原生全屏按钮点了是没反应的。

### 安全

- 只绑 `127.0.0.1`，路径带 128 位随机 token，每次启动重生成
- 资源路径先解码再规范化，`..` / `.` / 反斜杠 / 空字节一律拒绝
- 反向代理域名白名单，只允许平台自家 CDN，不做开放代理
- 保存只接受白名单地址，文件名过滤路径分隔符并折叠 `..`
- 上游 `Content-Type` / `Range` 过滤 CRLF，避免响应拆分与头注入
- WebView 关闭 `allowFileAccess` / `allowContentAccess`，混合内容 `NEVER_ALLOW`，
  页面权限请求（麦克风 / 摄像头）一律拒绝

---

## 测试

不依赖真机，全部可在电脑上跑。

```bat
node scripts\test-java.mjs        :: 91 项 JVM 断言
node scripts\verify-apk.mjs       :: 10 项 APK 自检
```

| 套件 | 覆盖 | 项数 |
| --- | --- | --- |
| `tools/SecurityTest.java` | 路径穿越、白名单、文件名清洗、头注入 | 43 |
| `tools/SelfTest.java` | 链接识别、资源映射、直链生成、真实联网解析 | 21 |
| `tools/DetailTest.java` | 浏览器取数链路（用真实抓取的 JSON 样本） | 15 |
| `tools/ProxyTest.java` | 同源代理、Range、token、白名单 | 6 |
| `tools/MatrixTest.java` | 平台 × 类型四组合 | 4 |
| `tools/NoteTest.java` | 图文作品 | 2 |
| `scripts/verify-apk.mjs` | 条目路径、对齐、签名 | 10 |

界面回归用 puppeteer 驱动真实 Edge：

```bat
node tools\shot\final-check.mjs   :: 四种内容组合渲染
node tools\shot\ui-check2.mjs     :: 预览手势、设置、确认框
node tools\shot\ui-save.mjs       :: 保存进度与失败处理
node tools\shot\ui-topgap.mjs     :: 四种屏幕密度的顶部安全区
node tools\shot\ui-zoom.mjs       :: 缩放、回弹、切图重置
node tools\shot\ui-update.mjs     :: 检查更新的三种结果（有新版本 / 已最新 / 断网）
node tools\shot\ui-player.mjs     :: 全屏播放要接着放（同一个 video、进度延续）
```

---

## 已知限制

- **没有后台自动更新**。APK 只能手动装；设置里的「检查更新」只负责提醒并引导下载。
- **只在电脑上验证过**。真机由作者自行安装验证，不同 ROM 的 WebView 版本可能表现不同。
- 抖音兜底路要跑页面 JS，比快路慢（3~5 秒）。
- 快手直链有签名与时效，保存要尽快。

---

## 关于 AI

这个项目的代码主要由 AI 辅助编写（DeepSeek），作者负责提需求、拍板方向、在真机上验证，并对发布负责。

写在这里不是为了免责，是想让看到的人知道**该用什么程度的信任来看这份代码**：
它能跑、有测试覆盖，但不代表经过专业安全审计。如果要在敏感环境里用，请自行审阅源码。

---

## 许可

[MIT](LICENSE)

请只用于**个人备份**、备份你自己发布的作品，或**已获授权**的素材。
不要二次发布、搬运或商用。作品版权归原作者所有。
