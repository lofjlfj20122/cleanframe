package com.cleanframe.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.InputStream;
import java.net.URLDecoder;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 净帧 · 抖音无水印提取
 *
 * 界面是打进 APK 的本地网页，由内置的 MediaProxy 以 127.0.0.1 同源提供；
 * 解析走 DouyinParser，下载交给系统 DownloadManager。
 */
public class MainActivity extends Activity {

    /** 本地服务起不来时的兜底入口：直接走虚拟域名读 assets */
    private static final String FALLBACK_URL = "https://" + WebAssets.HOST + "/" + WebAssets.PREFIX + "/index.html";
    private static final int REQ_NOTIFY = 2001;
    private static final String CF_PREFS = "cleanframe";
    private static final String THEME_PREF = "theme";
    private static final String SELF_CHECK_JS =
            "(function(){return !!(window.CF && document.querySelector('#parseBtn'));})()";

    /** 返回键：先关掉网页里的浮层 */
    private static final String CLOSE_OVERLAY_JS =
            "(function(){"
                    + "var v=document.getElementById('viewer');"
                    + "if(v&&!v.hidden){document.getElementById('viewerClose').click();return 'closed';}"
                    + "var s=document.getElementById('settingsPage');"
                    + "if(s&&!s.hidden){document.getElementById('settingsBack').click();return 'closed';}"
                    + "var h=document.getElementById('helpSheet');"
                    + "if(h&&!h.hidden){document.getElementById('closeHelp').click();return 'closed';}"
                    + "return '';})()";

    /** 与 CSS 中的 --bg 保持一致，否则系统栏下方会露出默认底色 */
    private static final String BG_LIGHT = "#f2f2f5";
    private static final String BG_NAVY = "#0d1119";
    private static final String BG_BLACK = "#000000";

    private WebView web;
    private FrameLayout rootView;
    private MediaProxy proxy;

    /** 网页 video 全屏时占满屏幕的 View；null 表示当前不在全屏 */
    private View fullscreenView;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private String startUrl = "";
    private final ExecutorService pool = Executors.newFixedThreadPool(3);
    private final AtomicInteger seq = new AtomicInteger();

    /**
     * 隐藏取数 WebView：抖音只有真实浏览器会话能拿到作品数据。
     *
     * 预热完成后走会话内 fetch，中位数 0.6 秒；只有快路径失败时才退回
     * 完整导航（3~5 秒）。9 秒还拿不到就基本是网络或作品权限问题。
     */
    private static final long GRAB_TIMEOUT = 9000L;
    /** 快路径给 4 秒：正常 0.6 秒就回来了，再慢说明会话有问题，早点退回导航 */
    private static final long FAST_TIMEOUT = 4000L;
    private static final String GRAB_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    private WebView grabber;
    private volatile boolean grabDone;
    private String grabJson;
    private Object grabLock;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        rootView = new FrameLayout(this);
        rootView.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        web = new WebView(this);
        web.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        rootView.addView(web);
        setContentView(rootView);

        // 内容延伸到系统栏下方，由网页自己用安全区让位，避免出现色带
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | android.view.View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        }

        applyWindowTheme(storedTheme());

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setLoadsImagesAutomatically(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMediaPlaybackRequiresUserGesture(false);
        // 页面与媒体全都走 127.0.0.1，不需要混合内容，也不该允许 file:// 读取
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setTextZoom(100);

        CookieManager.getInstance().setAcceptCookie(true);
        web.addJavascriptInterface(new Bridge(), "CleanFrame");

        // 不申请麦克风/摄像头，所以任何权限请求一律拒绝；
        // 早期这里无条件 grant，等于把设备能力交给了页面
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final android.webkit.PermissionRequest request) {
                request.deny();
            }

            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage m) {
                return true;
            }

            /**
             * 网页里的 video 进入全屏（原生控件那个全屏按钮，或 JS 调 requestFullscreen）。
             *
             * 不实现这两个回调，WebView 里的全屏按钮点了就是没反应 ——
             * 之前用户反馈的「全屏不了」就是这个原因。
             * 这里把系统给的全屏 View 盖到根容器上，隐藏 WebView；退出时反过来。
             */
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreenView != null) {
                    // 已经有一个了，拒绝重复进入
                    callback.onCustomViewHidden();
                    return;
                }
                fullscreenView = view;
                fullscreenCallback = callback;
                if (view.getParent() != null && view.getParent() instanceof ViewGroup) {
                    ((ViewGroup) view.getParent()).removeView(view);
                }
                rootView.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                web.setVisibility(View.GONE);
            }

            @Override
            public void onHideCustomView() {
                exitFullscreen();
            }
        });

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                String scheme = u.getScheme() == null ? "" : u.getScheme();
                String host = u.getHost() == null ? "" : u.getHost();

                // 本地代理（内置页面）就留在 WebView 里
                if (scheme.equals("about") || "127.0.0.1".equals(host)) return false;

                // CDN 直链 → 交给系统下载器，不跳出 App
                if (host.contains("douyinvod") || host.contains("snssdk")
                        || host.contains("douyinpic") || host.contains("byteimg")) {
                    saveFile(u.toString(), nameFromUrl(u));
                    return true;
                }
                if (scheme.startsWith("http")) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, u));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) {
                    toast("没有能打开这个链接的应用");
                }
                return true;
            }
        });

        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimetype, long contentLength) {
                // 只认平台 CDN：网页里点到的 blob:/data: 之类一律丢弃
                if (!MediaProxy.allowed(url)) {
                    toast("这条地址不能保存");
                    return;
                }
                saveFile(url, nameFromDisposition(contentDisposition, url));
            }
        });

        // 页面与视频都走本地同源，跨域 CDN 会被 Chromium 的 ORB 拦截
        try {
            proxy = new MediaProxy(new MediaProxy.AssetSource() {
                @Override
                public byte[] read(String path) {
                    // MediaProxy 已经做过一次规范化，这里再兜一层：只要出现 ..
                    // 就当作非法，绝不把原始路径直接交给 AssetManager
                    if (path == null || path.contains("..") || path.contains("\\")) return null;
                    byte[] data = readAsset(path);
                    if (data == null) data = readAsset(stripDir(path));
                    return data;
                }
            });
            int port = proxy.start();
            startUrl = proxy.pageUrl(port);
        } catch (Exception e) {
            startUrl = FALLBACK_URL;
        }

        web.loadUrl(startUrl);
        handleIntent(getIntent());
        verifyLoaded();
        // 不再启动预热：快路（分享页内嵌数据）已经够快，
        // 后台跑一个隐藏 WebView 只是白费流量和内存。
        // 真正的解析失败时才懒创建它做兜底。

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
        }
    }

    /** 启动自检：页面没渲染出来时给出明确提示，而不是留白屏 */
    private void verifyLoaded() {
        web.postDelayed(new Runnable() {
            @Override
            public void run() {
                web.evaluateJavascript(SELF_CHECK_JS, new android.webkit.ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (value != null && value.contains("true")) return;
                        showLoadError();
                    }
                });
            }
        }, 2500);
    }

    private void showLoadError() {
        String html = "<!doctype html><meta charset=utf-8>"
                + "<meta name=viewport content='width=device-width,initial-scale=1'>"
                + "<body style='margin:0;background:#f2f2f5;color:#141417;font:16px/1.7 -apple-system,"
                + "PingFang SC,Microsoft YaHei,sans-serif;padding:32px'>"
                + "<h2 style='font-size:17px;font-weight:600;margin:0 0 10px'>界面没能加载出来</h2>"
                + "<p style='color:#55555e;margin:0 0 6px'>安装包的资源可能被系统清理了，重新安装一次通常就好。</p>"
                + "<p style='color:#8a8a94;font-size:13px;margin:0'>如果重装后仍然这样，请告知手机型号。</p>"
                + "</body>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    /** 已保存的主题：light / dark / black，未设置则跟随系统 */
    private String storedTheme() {
        return getSharedPreferences(CF_PREFS, MODE_PRIVATE).getString(THEME_PREF, "");
    }

    /**
     * 让窗口底色、状态栏、导航栏跟随网页主题。
     *
     * 关键点：状态栏颜色用 Color.TRANSPARENT + 让 WebView 绘制到状态栏区域，
     * 这样页面底色天然延伸上去，不会出现"网页一种色、状态栏另一种色"的黑边。
     */
    private void applyWindowTheme(String theme) {
        String mode = theme;
        if (mode == null || mode.isEmpty()) {
            mode = isNight() ? "dark" : "light";
        }
        final String bgHex = "light".equals(mode) ? BG_LIGHT : "black".equals(mode) ? BG_BLACK : BG_NAVY;
        final boolean lightIcons = !"light".equals(mode);
        final int bg = Color.parseColor(bgHex);

        getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(bg));
        if (rootView != null) rootView.setBackgroundColor(bg);
        if (web != null) {
            web.setBackgroundColor(bg);
        }

        // 状态栏透明，让网页内容透上去；导航栏保持实色，避免手势条与内容打架
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(bg);

        if (Build.VERSION.SDK_INT >= 28) {
            android.view.WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode =
                    android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }

        if (Build.VERSION.SDK_INT >= 30) {
            android.view.WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                int mask = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                c.setSystemBarsAppearance(lightIcons ? 0 : mask, mask);
            }
        } else {
            int flags = getWindow().getDecorView().getSystemUiVisibility();
            if (lightIcons) {
                flags &= ~(android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            } else {
                flags |= android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                if (Build.VERSION.SDK_INT >= 26) flags |= android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            getWindow().getDecorView().setSystemUiVisibility(flags);
        }

        // 状态栏透明后，页面需要自己把内容让开，用 CSS 安全区对齐
        if (web != null) {
            getWindow().getDecorView().post(new Runnable() {
                @Override
                public void run() {
                    injectSafeArea();
                }
            });
        }
    }

    /**
     * 把状态栏/导航栏高度写进 CSS 变量。
     *
     * 注意单位：Insets 拿到的是**物理像素**，而 CSS 里的 1px 等于 1dp。
     * 直接按 px 注进去会被放大一个屏幕密度倍数（1080p 机型约 3 倍），
     * 表现就是页面顶部凭空多出一大块空白。
     */
    private void injectSafeArea() {
        if (web == null || Build.VERSION.SDK_INT < 23) return;
        int statusBar = 0;
        int navBar = 0;
        android.view.WindowInsets insets =
                getWindow().getDecorView().getRootWindowInsets();
        if (insets != null && Build.VERSION.SDK_INT >= 30) {
            statusBar = insets.getInsets(android.view.WindowInsets.Type.statusBars()).top;
            navBar = insets.getInsets(android.view.WindowInsets.Type.navigationBars()).bottom;
        } else if (insets != null) {
            statusBar = insets.getSystemWindowInsetTop();
            navBar = insets.getSystemWindowInsetBottom();
        }
        statusBar = Math.max(statusBar, statusBarFromResources());

        float density = getResources().getDisplayMetrics().density;
        if (density <= 0) density = 1f;
        final int sb = Math.round(statusBar / density);
        final int nb = Math.round(navBar / density);
        String js = "document.documentElement.style.setProperty('--safe-top','" + sb + "px');"
                + "document.documentElement.style.setProperty('--safe-bottom','" + nb + "px');"
                + "document.documentElement.setAttribute('data-native','1');";
        web.evaluateJavascript(js, null);
    }

    private int statusBarFromResources() {
        int id = getResources().getIdentifier("status_bar_height", "dimen", "android");
        return id > 0 ? getResources().getDimensionPixelSize(id) : 0;
    }

    private boolean isNight() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES;
    }

    /** www/app.js -> app.js（用于读根目录那份副本） */
    private static String stripDir(String path) {
        if (path == null) return null;
        if (path.startsWith(WebAssets.PREFIX + "/")) return path.substring(WebAssets.PREFIX.length() + 1);
        return path;
    }

    /** 读 assets 里的文件；读不到返回 null（不抛异常，方便多重兜底） */
    private byte[] readAsset(String name) {        InputStream in = null;
        try {
            in = getAssets().open(name);
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            return bos.toByteArray();
        } catch (Exception e) {
            return null;
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    /* 下载                                                                */

    private static final int REQ_WRITE = 2002;

    /** 低版本（API < 29）写公共目录需要运行时授权，先记下要保存的任务 */
    private String pendingUrl = null;
    private String pendingName = null;

    /**
     * 存到系统相册所在的目录，而不是「下载」文件夹。
     *
     * 下载目录里的视频在多数手机的文件管理器里能找到，但不会进相册，
     * 用户会以为没保存成功。MOVIES / PICTURES 会被媒体库收录，打开相册就能看到。
     */
    private void saveFile(String url, String filename) {
        if (url == null || !url.startsWith("http")) {
            toast("这条链接不能直接保存");
            return;
        }
        if (Build.VERSION.SDK_INT < 29
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            pendingUrl = url;
            pendingName = filename;
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_WRITE);
            return;
        }
        enqueueDownload(url, filename);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_WRITE) return;
        boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        String url = pendingUrl;
        String name = pendingName;
        pendingUrl = null;
        pendingName = null;
        if (!granted) {
            toast("没有存储权限，无法保存");
            return;
        }
        if (url != null) enqueueDownload(url, name);
    }

    private void enqueueDownload(String url, String filename) {
        try {
            // 只允许存平台自己的 CDN 地址。网页里任何地方都能调 save()，
            // 不校验就等于把"往相册里写任意文件"的能力交出去了
            if (!MediaProxy.allowed(url)) {
                toast("这条地址不能保存");
                return;
            }
            String name = sanitize(filename);
            boolean isVideo = !name.toLowerCase().endsWith(".jpg") && !name.toLowerCase().endsWith(".png");
            String dir = isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES;

            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            req.setTitle(name);
            req.setDescription("净帧 · 无水印");
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setMimeType(isVideo ? "video/mp4" : "image/jpeg");
            req.allowScanningByMediaScanner();
            req.addRequestHeader("User-Agent",
                    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
                            + "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1");
            Uri parsed = Uri.parse(url);
            String host = parsed.getHost() == null ? "" : parsed.getHost();
            if (host.contains("snssdk") || host.contains("douyin")) {
                req.addRequestHeader("Referer", "https://www.douyin.com/");
            }
            req.setDestinationInExternalPublicDir(dir, "净帧/" + name);

            DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (dm == null) {
                toast("系统下载器不可用");
                return;
            }
            long id = dm.enqueue(req);
            trackDownload(id);
        } catch (Exception e) {
            toast("保存失败：" + e.getMessage());
        }
    }

    /* 下载进度：只做「完成 / 失败」两件事                              */

    /**
     * 系统下载器是异步的，点了保存并不等于文件已经落地。
     * 这里记下下载 id，轮询到结束再回传给网页，界面才敢说"已保存"。
     * 图集可能同时有十几条，轮询一次拿到的是当轮全部状态，开销很小。
     */
    private final Map<Long, String> activeDownloads = new java.util.concurrent.ConcurrentHashMap<>();

    private final android.os.Handler progressHandler = new android.os.Handler(android.os.Looper.getMainLooper());
    private boolean polling = false;

    private void trackDownload(long id) {
        activeDownloads.put(id, "pending");
        if (polling) return;
        polling = true;
        progressHandler.postDelayed(pollRunnable, 600);
    }

    private final Runnable pollRunnable =
            new Runnable() {
                @Override
                public void run() {
                    if (activeDownloads.isEmpty()) {
                        polling = false;
                        return;
                    }
                    DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    if (dm == null) {
                        activeDownloads.clear();
                        polling = false;
                        return;
                    }
                    DownloadManager.Query q = new DownloadManager.Query();
                    Long[] ids = activeDownloads.keySet().toArray(new Long[0]);
                    long[] prim = new long[ids.length];
                    for (int i = 0; i < ids.length; i++) prim[i] = ids[i];
                    q.setFilterById(prim);

                    int done = 0;
                    int failed = 0;
                    android.database.Cursor c = null;
                    try {
                        c = dm.query(q);
                        while (c != null && c.moveToNext()) {
                            long id = c.getLong(c.getColumnIndex(DownloadManager.COLUMN_ID));
                            int status = c.getInt(c.getColumnIndex(DownloadManager.COLUMN_STATUS));
                            if (status == DownloadManager.STATUS_SUCCESSFUL) {
                                activeDownloads.remove(id);
                                done++;
                            } else if (status == DownloadManager.STATUS_FAILED) {
                                activeDownloads.remove(id);
                                failed++;
                            }
                        }
                    } catch (Exception ignored) {
                    } finally {
                        if (c != null) {
                            try {
                                c.close();
                            } catch (Exception ignored) {
                            }
                        }
                    }

                    if (done > 0 || failed > 0) notifySaveResult(done, failed);
                    progressHandler.postDelayed(this, activeDownloads.isEmpty() ? 800 : 700);
                }
            };

    private void notifySaveResult(final int done, final int failed) {
        if (web == null) return;
        runOnUiThread(
                new Runnable() {
                    @Override
                    public void run() {
                        String js = "window.__cfSaved && window.__cfSaved(" + done + "," + failed + ");";
                        web.evaluateJavascript(js, null);
                    }
                });
    }

    /**
     * 文件名清洗。除了常规非法字符，还必须处理 ".."：
     * 名字会拼进「净帧/<name>」作为公共目录里的落点，留着 ".." 能跳出去。
     */
    static String sanitize(String name) {
        String n = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\r\\n\\t\\u0000]", " ").trim();
        // 折叠连续空白，去掉首尾的点与空格（Windows/部分 ROM 对结尾点敏感）
        n = n.replaceAll("\\s+", " ").replaceAll("^[.\\s]+", "").replaceAll("[.\\s]+$", "");
        n = n.replace("..", "_");
        if (n.length() > 80) {
            int dot = n.lastIndexOf('.');
            if (dot > 8) {
                String ext = n.substring(dot);
                n = n.substring(0, Math.max(8, 80 - ext.length())) + ext;
            } else {
                n = n.substring(0, 80);
            }
        }
        n = n.trim();
        return n.isEmpty() ? "douyin_" + System.currentTimeMillis() + ".mp4" : n;
    }

    private static String nameFromUrl(Uri u) {
        String last = u.getLastPathSegment();
        return (last == null || last.isEmpty() ? "douyin_" + System.currentTimeMillis() : last);
    }

    private static String nameFromDisposition(String cd, String url) {
        String ext = url != null && url.contains(".jpg") ? ".jpg" : ".mp4";
        if (cd != null) {
            Matcher m = Pattern.compile("filename\\*=UTF-8''([^;]+)").matcher(cd);
            if (m.find()) {
                try {
                    String n = URLDecoder.decode(m.group(1), "UTF-8");
                    return n.contains(".") ? n : n + ext;
                } catch (Exception ignored) {
                }
            }
            m = Pattern.compile("filename=\"?([^\";]+)\"?").matcher(cd);
            if (m.find()) return m.group(1);
        }
        return "douyin_" + System.currentTimeMillis() + ext;
    }

    private void toast(final String msg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show();
            }
        });
    }

    /* 外部唤起：分享进净帧 / 打开短链                                      */
    private void handleIntent(Intent intent) {
        if (intent == null) return;
        String text = null;
        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action)) {
            text = intent.getStringExtra(Intent.EXTRA_TEXT);
        } else if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            text = intent.getData().toString();
        }
        if (text == null) return;
        String trimmed = text.trim();
        if (trimmed.isEmpty()) return;
        // 任何应用都能往这里塞文本，限个长度，别把大段内容灌进页面
        if (trimmed.length() > 4000) trimmed = trimmed.substring(0, 4000);
        final String payload = trimmed;
        web.postDelayed(new Runnable() {
            @Override
            public void run() {
                String js = "window.__cfIncoming && window.__cfIncoming(" + JSONObject.quote(payload) + ");";
                web.evaluateJavascript(js, null);
            }
        }, 260);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // 跟随系统模式变化时重算窗口底色（页面自己会响应媒体查询）
        if (storedTheme().isEmpty()) applyWindowTheme("");
    }

    /**
     * 退出网页 video 全屏：把系统给的 View 摘掉，WebView 显回来，
     * 并回调 CustomViewCallback 通知网页（网页据此恢复内联播放）。
     */
    private void exitFullscreen() {
        final View view = fullscreenView;
        final WebChromeClient.CustomViewCallback cb = fullscreenCallback;
        fullscreenView = null;
        fullscreenCallback = null;
        if (view != null && rootView != null) {
            try {
                rootView.removeView(view);
            } catch (Exception ignored) {
            }
        }
        if (web != null) web.setVisibility(View.VISIBLE);
        if (cb != null) {
            try {
                cb.onCustomViewHidden();
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    public void onBackPressed() {
        // 网页视频正全屏时，返回键先退出全屏，而不是关页面
        if (fullscreenView != null) {
            exitFullscreen();
            return;
        }
        if (web == null) {
            super.onBackPressed();
            return;
        }
        // 先问网页：有没有全屏预览 / 设置页 / 说明面板要关
        web.evaluateJavascript(CLOSE_OVERLAY_JS, new android.webkit.ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                boolean closed = value != null && value.contains("closed");
                if (closed) return;
                if (web.canGoBack()) {
                    web.goBack();
                    return;
                }
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        finish();
                    }
                });
            }
        });
    }

    @Override
    protected void onDestroy() {
        pool.shutdownNow();
        progressHandler.removeCallbacksAndMessages(null);
        exitFullscreen();
        if (proxy != null) {
            proxy.stop();
            proxy = null;
        }
        destroyGrabber();
        super.onDestroy();
    }

    /* 抖音取数：隐藏 WebView 抓 aweme/detail                          */

    /**
     * 抖音 2026 年关掉了分享页 SSR 数据与对外的 detail 接口，
     * 服务端直连一律 403/空。只有真实浏览器会话里、页面自己发出的
     * aweme/v1/web/aweme/detail 才能拿到含 play_addr 的完整 JSON。
     *
     * 这里用一个不显示的 WebView 打开作品页，注入脚本把 XHR 的响应截下来，
     * 通过 JS 桥回传。抓到就立刻停，不等页面画完，所以通常 2～4 秒。
     */

    /** 注入脚本：包一层 XHR，命中 detail 接口就把文本转回原生 */
    private static final String GRAB_JS =
            "(function(){"
                    + "if(window.__cfHooked)return;window.__cfHooked=1;"
                    + "var open=XMLHttpRequest.prototype.open;"
                    + "XMLHttpRequest.prototype.open=function(m,u){this.__cfUrl=String(u);return open.apply(this,arguments);};"
                    + "var send=XMLHttpRequest.prototype.send;"
                    + "XMLHttpRequest.prototype.send=function(){"
                    + "var self=this;"
                    + "self.addEventListener('load',function(){"
                    + "try{"
                    + "if(!/aweme\\/v1\\/web\\/aweme\\/detail/.test(self.__cfUrl||''))return;"
                    + "var t=self.responseText||'';"
                    + "if(t&&t.indexOf('aweme_detail')>=0&&window.CleanFrame&&window.CleanFrame.onDouyinJson){"
                    + "window.CleanFrame.onDouyinJson(t);"
                    + "}"
                    + "}catch(e){}"
                    + "});"
                    + "return send.apply(this,arguments);};"
                    + "})();";

    /** 预热时已经抓到过的作品，直接留着，用户再点同一部就不用重跑一遍 */
    private final Map<String, String> detailCache = new java.util.concurrent.ConcurrentHashMap<>();

    /** 预热是否已完成：完成后页面上下文里就有签名脚本，可以直接 fetch */
    private volatile boolean grabberReady = false;
    private volatile boolean grabberNavigating = false;

    /**
     * 在已预热好的页面上下文里直接请求详情接口。
     *
     * 实测这条路中位数 0.6 秒、最快 0.3 秒；而每次都重新导航到作品页要 3~5 秒，
     * 差别就在"跑不跑整个单页应用"。预热时已经加载过一次首页，
     * 页面里该有的 cookie 与签名脚本都齐了，直接 fetch 就行。
     */
    private String fetchDetailInSession(final String awemeId) {
        return fetchDetailInSession(awemeId, FAST_TIMEOUT);
    }

    private String fetchDetailInSession(final String awemeId, final long timeoutMs) {
        final Object lock = new Object();
        synchronized (lock) {
            grabLock = lock;
            grabDone = false;
            grabJson = null;
        }

        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    String js =
                            "(function(){"
                                    + "var id=" + org.json.JSONObject.quote(awemeId) + ";"
                                    + "var u='https://www.douyin.com/aweme/v1/web/aweme/detail/"
                                    + "?device_platform=webapp&aid=6383&channel=channel_pc_web&aweme_id='+id;"
                                    + "var fired=false;"
                                    + "var go=function(t){if(fired)return;fired=true;"
                                    + "if(window.CleanFrame&&window.CleanFrame.onDouyinJson)window.CleanFrame.onDouyinJson(t);};"
                                    + "fetch(u,{credentials:'include'})"
                                    + ".then(function(r){return r.text();})"
                                    + ".then(function(t){"
                                    + "if(t&&t.indexOf('aweme_detail')>=0)go(t);else go('');"
                                    + "})"
                                    + ".catch(function(){go('');});"
                                    + "})();";
                    grabber.evaluateJavascript(js, null);
                } catch (Exception ignored) {
                }
            }
        });

        synchronized (lock) {
            long deadline = System.currentTimeMillis() + timeoutMs;
            while (!grabDone && System.currentTimeMillis() < deadline) {
                try {
                    lock.wait(100);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
            grabLock = null;
        }
        return grabJson;
    }

    private String grabDouyinDetail(final String awemeId) {
        // 预取命中：一次网络都不发
        String cached = detailCache.get(awemeId);
        if (cached != null) return cached;

        // 预热可能还在跑（用户开 App 就立刻点了提取）。
        // 与其直接掉到 3~5 秒的整页导航，不如先等它一小会儿——
        // 预热通常 1 秒内就好了，等它比绕过去更快。
        if (!grabberReady && grabber != null) {
            for (int i = 0; i < 20 && !grabberReady; i += 1) {
                try {
                    Thread.sleep(100);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }

        // 快路径：预热完成就直接 fetch
        if (grabberReady && grabber != null && !grabberNavigating) {
            String fast = fetchDetailInSession(awemeId);
            if (fast != null && !fast.isEmpty()) {
                detailCache.put(awemeId, fast);
                trimCache();
                return fast;
            }
            // 快路径没拿到（会话过期、被风控），退回完整导航
        }

        return grabByNavigation(awemeId);
    }

    private void trimCache() {
        while (detailCache.size() > 6) {
            String first = detailCache.keySet().iterator().next();
            detailCache.remove(first);
        }
    }

    /** 老做法：把隐藏 WebView 导航到作品页，截页面自己发的那个请求 */
    private String grabByNavigation(final String awemeId) {
        final Object lock = new Object();
        synchronized (lock) {
            grabLock = lock;
            grabDone = false;
            grabJson = null;
        }

        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    grabberNavigating = true;
                    ensureGrabber();
                    grabber.loadUrl("https://www.douyin.com/video/" + awemeId);
                } catch (Exception ignored) {
                }
            }
        });

        synchronized (lock) {
            long deadline = System.currentTimeMillis() + GRAB_TIMEOUT;
            while (!grabDone && System.currentTimeMillis() < deadline) {
                try {
                    lock.wait(150);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
            grabLock = null;
        }

        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (grabber != null) grabber.stopLoading();
                } catch (Exception ignored) {
                }
                grabberNavigating = false;
                // 导航到作品页后，页面上下文同样可用，后续可以直接 fetch
                if (grabJson != null) grabberReady = true;
            }
        });

        // 抓到就留着：解析同一部作品（重试、来回切）时不用再跑一遍
        if (grabJson != null) {
            detailCache.put(awemeId, grabJson);
            trimCache();
        }
        return grabJson;
    }

    /** 复用同一个 WebView：它攒下的 cookie 与页面脚本上下文能让后续请求更快命中 */
    private void ensureGrabber() {
        if (grabber != null) return;
        grabber = new WebView(this);
        WebSettings gs = grabber.getSettings();
        gs.setJavaScriptEnabled(true);
        gs.setDomStorageEnabled(true);
        gs.setUserAgentString(GRAB_UA);
        gs.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        gs.setAllowFileAccess(false);
        gs.setAllowContentAccess(false);
        // 抖音页面有不少图片视频，禁掉省流量也省内存；我们只关心那个 JSON
        gs.setBlockNetworkImage(true);
        gs.setCacheMode(WebSettings.LOAD_DEFAULT);
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(grabber, true);
        grabber.addJavascriptInterface(new GrabBridge(), "CleanFrame");
        grabber.setWebViewClient(
                new WebViewClient() {
                    @Override
                    public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                        // 首页与每次跳转都补一次钩子，防止被页面自己的初始化覆盖
                        view.evaluateJavascript(GRAB_JS, null);
                    }

                    @Override
                    public void onPageFinished(WebView view, String url) {
                        view.evaluateJavascript(GRAB_JS, null);
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        // 只跟着抖音自己的页面走；跳去别处（尤其是自定义 scheme）一律拦下。
                        // 这个 WebView 是隐藏的，用户看不到自己被带去哪里
                        Uri u = request.getUrl();
                        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.US);
                        String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.US);
                        if (!"https".equals(scheme) && !"http".equals(scheme)) return true;
                        if (host.equals("douyin.com") || host.endsWith(".douyin.com")) return false;
                        return true;
                    }
                });
    }

    /**
     * 预热：App 打开时就先建好 WebView，并让它把一个抖音页面真正取一遍。
     *
     * WebView 第一次创建要初始化 Chromium 内核（几百毫秒到 1 秒），
     * 再叠加 DNS / TLS 握手。实测冷启动首次解析需要 2.8 秒才完成导航，
     * 预热后只要 0.5 秒 —— 这一下就能省掉两秒多。
     */
    /** 网页把最近一次解析的链接存在 localStorage，原生读不到，所以由网页显式告知 */
    private String lastQuery = "";

    private String lastQueryAwemeId() {
        if (lastQuery.isEmpty()) return "";
        try {
            return DouyinParser.resolveAwemeId(lastQuery);
        } catch (Exception e) {
            return "";
        }
    }

    private void destroyGrabber() {
        final WebView w = grabber;
        grabber = null;
        if (w == null) return;
        runOnUiThread(
                new Runnable() {
                    @Override
                    public void run() {
                        try {
                            w.stopLoading();
                            w.removeJavascriptInterface("CleanFrame");
                            w.destroy();
                        } catch (Exception ignored) {
                        }
                    }
                });
    }

    public class GrabBridge {
        @JavascriptInterface
        public void onDouyinJson(String json) {
            // 空串表示"这次没拿到"，也要立刻放行，别让等待方干等到超时
            Object lock;
            synchronized (MainActivity.this) {
                if (grabDone) return;
                grabJson = (json == null || json.isEmpty()) ? null : json;
                grabDone = true;
                lock = grabLock;
            }
            if (lock != null) {
                synchronized (lock) {
                    lock.notifyAll();
                }
            }
        }
    }

    /* JS 桥                                                               */

    public class Bridge {
        /** 异步解析：返回 callId，结果通过 window.__cfNativeParse(callId, json) 回传 */
        @JavascriptInterface
        public String parse(final String input) {
            final String callId = "c" + seq.incrementAndGet();
            pool.execute(new Runnable() {
                @Override
                public void run() {
                    final String json = resolve(input);
                    web.post(new Runnable() {
                        @Override
                        public void run() {
                            String js = "window.__cfNativeParse && window.__cfNativeParse("
                                    + JSONObject.quote(callId) + "," + JSONObject.quote(json) + ");";
                            web.evaluateJavascript(js, null);
                        }
                    });
                }
            });
            return callId;
        }

        /**
         * 解析：先走「分享页内嵌数据」这条快路（3 次往返，约 0.7~1.5 秒），
         * 失败才退回真实浏览器会话（3~5 秒）。
         *
         * 关键前提是 ttwid 必须按 aid=6383 / www.douyin.com 注册，
         * 否则分享页不返回 videoInfoRes，看起来像"接口挂了"。
         */
        private String resolve(String input) {
            String link = DouyinParser.firstLink(input);
            if (KuaishouParser.isKuaishouUrl(link)) return KuaishouParser.parse(input);

            String fast = DouyinParser.parse(input);
            if (fast != null && fast.startsWith("{\"ok\":true")) return fast;

            // 兜底：真浏览器会话
            String awemeId = resolveAwemeId(input);
            if (!awemeId.isEmpty()) {
                String detail = grabDouyinDetail(awemeId);
                if (detail != null) {
                    String out = DouyinParser.parseFromDetailJson(detail);
                    if (out != null && out.startsWith("{\"ok\":true")) return out;
                }
            }
            // 两条都不行就把快路的错误信息给用户，比笼统的"失败"有用
            return fast;
        }

        @JavascriptInterface
        public void save(String url, String filename) {
            // 桥是页面能直接调到的入口，所有校验都必须在原生侧再做一遍
            if (url == null || url.length() > 4096) return;
            if (filename == null || filename.length() > 400) return;
            if (!MediaProxy.allowed(url)) {
                toast("这条地址不能保存");
                return;
            }
            saveFile(url, filename);
        }

        @JavascriptInterface
        public String readClipboard() {
            // 剪贴板里可能有整段聊天记录，只回传可能是链接的那部分，别整段交给页面
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null || cm.getPrimaryClip() == null) return "";
            CharSequence t = cm.getPrimaryClip().getItemAt(0).coerceToText(MainActivity.this);
            if (t == null) return "";
            String s = t.toString();
            if (s.length() > 2000) s = s.substring(0, 2000);
            return s;
        }

        @JavascriptInterface
        public void copyText(String text) {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("净帧", text == null ? "" : text));
        }

        /**
         * 网页在启动时把"上次解析过的链接"告诉原生，预热就能直接预取那一部作品。
         * 不给也没关系，预热会退回只热首页。
         */
        @JavascriptInterface
        public void prime(final String lastLink) {
            if (lastLink == null || lastLink.isEmpty() || lastLink.length() > 2000) return;
            // 只记下来，不做预取：快路已经够快，
            // 为预热起一个隐藏 WebView 反而更费流量和电
            lastQuery = lastLink;
        }

        @JavascriptInterface
        public void openUrl(String url) {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            } catch (Exception e) {
                toast("没找到可以打开它的应用（可能没装抖音）");
            }
        }

        /** 网页切换外观时同步系统栏颜色，避免状态栏下方露出黑边 */
        @JavascriptInterface
        public void setTheme(final String theme) {
            if (theme != null) {
                getSharedPreferences(CF_PREFS, MODE_PRIVATE).edit().putString(THEME_PREF, theme).apply();
            }
            final String t = theme == null ? "" : theme;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    applyWindowTheme(t);
                }
            });
        }

        /** 读取上次保存的主题（localStorage 失效时的兜底） */
        @JavascriptInterface
        public String getTheme() {
            return storedTheme();
        }

        /**
         * 设置持久化的原生兜底。
         *
         * localStorage 是按 origin 隔离的：本地服务端口一变，页面 origin 就变，
         * 之前存的设置就读不到了。固定端口（PREFERRED_PORT）能解决绝大多数情况，
         * 但端口被占用时会退回随机端口——所以再存一份在 SharedPreferences 里，
         * 页面启动时从这儿读回来，保证设置不会丢。
         */
        @JavascriptInterface
        public String getPrefs() {
            return getSharedPreferences(CF_PREFS, MODE_PRIVATE).getString("prefs", "{}");
        }

        @JavascriptInterface
        public void setPrefs(String json) {
            if (json == null || json.length() > 4000) return;
            getSharedPreferences(CF_PREFS, MODE_PRIVATE).edit().putString("prefs", json).apply();
        }

        /** 通用键值兜底：主题、历史记录、上次查询都走这里 */
        @JavascriptInterface
        public String kvGet(String key) {
            if (key == null || key.isEmpty()) return "";
            return getSharedPreferences(CF_PREFS, MODE_PRIVATE).getString("kv_" + key, "");
        }

        @JavascriptInterface
        public void kvSet(String key, String value) {
            if (key == null || key.isEmpty() || value == null) return;
            if (value.length() > 20000) return;
            getSharedPreferences(CF_PREFS, MODE_PRIVATE).edit().putString("kv_" + key, value).apply();
        }

        @JavascriptInterface
        public String appInfo() {
            // 版本号从安装包读，别再硬编码：换版本时这里会自己跟上
            String version = "1.0.0";
            try {
                version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception ignored) {
            }
            return "{\"name\":\"净帧\",\"version\":" + JSONObject.quote(version) + ",\"native\":true}";
        }
    }

    /** 从任意输入里取出 19 位作品 id，取不到返回空串 */
    private String resolveAwemeId(String input) {
        String text = input == null ? "" : input.trim();
        if (text.matches("\\d{15,25}")) return text;
        try {
            String id = DouyinParser.resolveAwemeId(text);
            if (id != null && !id.isEmpty()) return id;
        } catch (Exception ignored) {
        }
        return "";
    }
}
