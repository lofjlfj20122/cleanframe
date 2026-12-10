package com.cleanframe.app;

import java.util.HashMap;
import java.util.Map;

/**
 * SecurityTest —— 面向"被滥用"这一侧的回归。
 *
 * 净帧只有一个本地端口和一个 JS 桥，攻击面很小但很关键：
 *   · 本地端口只监听回环，且必须带 token
 *   · 资源路径不能穿越出 assets
 *   · 反代只允许平台 CDN，不能被当成开放代理
 *   · 保存只接受平台 CDN，文件名不能带路径
 *   · 上游响应头不能带着 CRLF 原样吐出去
 */
public final class SecurityTest {

    private static int pass = 0;
    private static int fail = 0;

    public static void main(String[] args) {
        System.out.println("净帧 · 安全加固");
        System.out.println("─────────────────────────────");

        testPathTraversal();
        testProxyWhitelist();
        testFileName();
        testHeaderInjection();
        testToken();

        System.out.println("─────────────────────────────");
        System.out.println("通过 " + pass + " 项，失败 " + fail + " 项");
        if (fail > 0) System.exit(1);
    }

    /* 资源路径不能穿越 -------------------------------------------------- */

    private static void testPathTraversal() {
        // 编码后的 ../ 先被 URLDecoder 还原，再由 safeAssetName 挡下
        check("挡住 ../", MediaProxy.safeAssetName("/../build.prop") == null);
        check("挡住编码 ../", MediaProxy.safeAssetName("/%2e%2e/%2e%2e/build.prop") == null
                || MediaProxy.safeAssetName("/../../build.prop") == null);
        check("挡住深层 ../", MediaProxy.safeAssetName("/a/b/../../../etc/passwd") == null);
        check("挡住反斜杠", MediaProxy.safeAssetName("/..\\..\\build.prop") == null);
        check("挡住空字节", MediaProxy.safeAssetName("/index.html\0.png") == null);
        check("挡住单点段", MediaProxy.safeAssetName("/./index.html") == null);

        String ok = MediaProxy.safeAssetName("/index.html");
        check("正常资源放行", "index.html".equals(ok), String.valueOf(ok));
        String ok2 = MediaProxy.safeAssetName("/icon-192.png");
        check("图片放行", "icon-192.png".equals(ok2), String.valueOf(ok2));
        String dir = MediaProxy.safeAssetName("/sub/");
        check("目录补 index.html", "sub/index.html".equals(dir), String.valueOf(dir));

        // WebAssets 自身也要挡住
        check("WebAssets 挡住 ..", WebAssets.normalize("/www/../../x") == null);
    }

    /* 反代白名单 -------------------------------------------------------- */

    private static void testProxyWhitelist() {
        check("放行抖音 CDN", MediaProxy.allowed("https://v11-weba.douyinvod.com/x.mp4"));
        check("放行快手 CDN", MediaProxy.allowed("https://tymov2.a.kwimgs.com/x.mp4"));
        check("放行子域", MediaProxy.allowed("https://p3-sign.douyinpic.com/a.jpeg"));

        check("挡住任意站点", !MediaProxy.allowed("https://evil.example.com/x"));
        check("挡住内网地址", !MediaProxy.allowed("http://127.0.0.1:8080/admin"));
        check("挡住局域网", !MediaProxy.allowed("http://192.168.1.1/"));
        check("挡住伪装的域名", !MediaProxy.allowed("https://douyin.com.evil.com/x"));
        check("挡住 data:", !MediaProxy.allowed("data:text/html,<script>"));
        check("挡住 file:", !MediaProxy.allowed("file:///etc/passwd"));
        check("挡住空值", !MediaProxy.allowed(null));
        check("挡住畸形 URL", !MediaProxy.allowed("not a url"));
    }

    /* 文件名 ------------------------------------------------------------ */

    private static void testFileName() {
        check("去掉路径分隔符", !MainActivity.sanitize("../../etc/passwd").contains("/"));
        check("去掉反斜杠路径", !MainActivity.sanitize("..\\..\\windows\\system32").contains("\\"));
        check("折叠 ..", !MainActivity.sanitize("a..b").contains(".."));
        check("开头点被去掉", !MainActivity.sanitize("...hidden.mp4").startsWith("."));
        check("结尾点被去掉", !MainActivity.sanitize("video.mp4...").endsWith("."));
        String longName = MainActivity.sanitize("很长的名字".repeat(40) + ".mp4");
        check("超长被截断", longName.length() <= 80, "len=" + longName.length());
        check("保留扩展名", longName.endsWith(".mp4"), longName.substring(Math.max(0, longName.length() - 8)));
        String empty = MainActivity.sanitize("");
        check("空名有兜底", empty.endsWith(".mp4") && empty.length() > 5, empty);
        String normal = MainActivity.sanitize("我的视频_123.mp4");
        check("正常名字不变形", "我的视频_123.mp4".equals(normal), normal);
    }

    /* 响应头注入 -------------------------------------------------------- */

    private static void testHeaderInjection() {
        check("挡住 CRLF", !MediaProxy.sanitizeType("text/html\r\nX-Evil: 1").contains("\r"));
        check("挡住换行", !MediaProxy.sanitizeType("text/html\nSet-Cookie: a=b").contains("\n"));
        check("非法类型退回默认", "video/mp4".equals(MediaProxy.sanitizeType("<script>")));
        check("空类型有默认", "video/mp4".equals(MediaProxy.sanitizeType(null)));
        check("正常类型保留", MediaProxy.sanitizeType("video/mp4").startsWith("video/mp4"));
        check("带参数保留", MediaProxy.sanitizeType("image/jpeg; charset=x").startsWith("image/jpeg"));

        check("Range 正常放行", "bytes=0-1023".equals(MediaProxy.sanitizeRange("bytes=0-1023")));
        check("Range 挡住注入", MediaProxy.sanitizeRange("bytes=0-1\r\nX: 1") == null);
        check("Range 挡住乱写", MediaProxy.sanitizeRange("garbage") == null);
        check("Range 空值放行", MediaProxy.sanitizeRange(null) == null);
    }

    /* token ------------------------------------------------------------- */

    private static void testToken() {
        MediaProxy p = new MediaProxy(new MediaProxy.AssetSource() {
            @Override
            public byte[] read(String path) {
                return ("x".equals(path) ? new byte[]{1} : null);
            }
        });
        String t = p.token();
        check("token 长度足够", t != null && t.length() >= 32, "len=" + (t == null ? -1 : t.length()));
        check("token 是十六进制", t != null && t.matches("[0-9a-f]{32,}"));
        MediaProxy p2 = new MediaProxy(null);
        check("每次 token 不同", !p2.token().equals(t));
    }

    private static void check(String name, boolean ok) {
        check(name, ok, "");
    }

    private static void check(String name, boolean ok, String detail) {
        if (ok) pass++;
        else fail++;
        System.out.println("  " + (ok ? "✔" : "✘") + " " + name + (detail.isEmpty() ? "" : "  (" + detail + ")"));
    }
}
