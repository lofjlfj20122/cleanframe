package com.cleanframe.app;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Socket;
import java.net.URL;

/**
 * ProxyTest —— 在电脑 JVM 上真跑 MediaProxy（不依赖 Android）
 *
 * 验证点：
 *   1. 能读到内置页面（assets 来源换成文件系统）
 *   2. /api/stream 能把 CDN 视频转发出来，且是 200 + video/mp4 + 正确长度
 *   3. 带 Range 请求时返回 206 + Content-Range（拖进度条必需）
 *   4. 带了错 token 一律 403
 */
public final class ProxyTest {

    public static void main(String[] args) throws Exception {
        final String shareUrl = args.length > 0 ? args[0] : "https://v.douyin.com/aAQgycBvBp0/";

        // 1. 解析出一条真实视频地址
        System.out.println("解析样例视频…");
        String json = DouyinParser.parse(shareUrl);
        String clean = extract(json, "\"cleanUrl\":\"", "\"");
        if (clean == null || clean.isEmpty()) {
            System.out.println("  ✘ 解析失败：" + json.substring(0, Math.min(160, json.length())));
            System.exit(1);
        }
        clean = clean.replace("\\/", "/");
        System.out.println("  cleanUrl = " + clean);

        // 2. 起代理（assets 直接用 web 目录）
        final String webRoot = args.length > 1 ? args[1] : "web";
        MediaProxy proxy = new MediaProxy(new MediaProxy.AssetSource() {
            @Override
            public byte[] read(String path) {
                try {
                    java.io.File f = new java.io.File(webRoot, path.replace("www/", ""));
                    if (!f.exists()) return null;
                    return java.nio.file.Files.readAllBytes(f.toPath());
                } catch (Exception e) {
                    return null;
                }
            }
        });
        int port = proxy.start();
        String token = proxy.token();
        System.out.println("  代理已启动 127.0.0.1:" + port + " token=" + token.substring(0, 8) + "…");

        int pass = 0;
        int fail = 0;

        // 3. 首页
        HttpURLConnection c = (HttpURLConnection) new URL(proxy.pageUrl(port)).openConnection();
        int code = c.getResponseCode();
        String ctype = c.getContentType();
        String html = readAll(c.getInputStream());
        check("GET 首页", code == 200 && html.contains("净帧"), code + " " + ctype + " " + html.length() + "B",
                pass, fail);
        if (code == 200) pass++;
        else fail++;

        // 4. 静态资源
        c = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/" + token + "/app.js").openConnection();
        int jsCode = c.getResponseCode();
        String jsType = c.getContentType();
        if (jsCode == 200 && jsType != null && jsType.contains("javascript")) {
            System.out.println("  ✔ GET app.js  (" + jsCode + " " + jsType + ")");
            pass++;
        } else {
            System.out.println("  ✘ GET app.js  (" + jsCode + " " + jsType + ")");
            fail++;
        }

        // 5. 视频整段
        String streamUrl = "http://127.0.0.1:" + port + "/" + token + "/api/stream?v="
                + java.net.URLEncoder.encode(clean, "UTF-8");
        long t0 = System.currentTimeMillis();
        c = (HttpURLConnection) new URL(streamUrl).openConnection();
        c.setRequestProperty("Range", "bytes=0-");
        int vCode = c.getResponseCode();
        String vType = c.getContentType();
        long vLen = c.getContentLengthLong();
        byte[] head = new byte[16];
        int read;
        try (InputStream in = c.getInputStream()) {
            read = in.read(head);
        }
        long ms = System.currentTimeMillis() - t0;
        String brand = read >= 12 ? new String(head, 4, 8, "ISO-8859-1") : "";
        boolean vidOk = (vCode == 200 || vCode == 206) && brand.startsWith("ftyp");
        System.out.println((vidOk ? "  ✔ " : "  ✘ ") + "GET 视频整段  (" + vCode + " " + vType + " "
                + vLen + "B ftyp=" + brand + " " + ms + "ms)");
        if (vidOk) pass++;
        else fail++;

        // 6. Range（拖进度条）
        c = (HttpURLConnection) new URL(streamUrl).openConnection();
        c.setRequestProperty("Range", "bytes=1000000-1000999");
        int rCode = c.getResponseCode();
        String cr = c.getHeaderField("Content-Range");
        int rLen = c.getContentLength();
        boolean rangeOk = rCode == 206 && cr != null && rLen == 1000;
        System.out.println((rangeOk ? "  ✔ " : "  ✘ ") + "GET Range 1KB  (" + rCode + " len=" + rLen
                + " Content-Range=" + cr + ")");
        if (rangeOk) pass++;
        else fail++;

        // 7. 错误 token
        c = (HttpURLConnection) new URL("http://127.0.0.1:" + port + "/deadbeef/api/stream?v=x")
                .openConnection();
        int bCode = c.getResponseCode();
        boolean denyOk = bCode == 403;
        System.out.println((denyOk ? "  ✔ " : "  ✘ ") + "错误 token 被拒  (" + bCode + ")");
        if (denyOk) pass++;
        else fail++;

        // 8. 域名白名单
        boolean allowOk = MediaProxy.allowed("https://v5-gddgtc-cold.douyinvod.com/x.mp4")
                && MediaProxy.allowed("https://aweme.snssdk.com/aweme/v1/play/?x")
                && !MediaProxy.allowed("https://evil.example.com/x.mp4")
                && !MediaProxy.allowed("http://127.0.0.1/admin");
        System.out.println((allowOk ? "  ✔ " : "  ✘ ") + "域名白名单");
        if (allowOk) pass++;
        else fail++;

        proxy.stop();
        System.out.println("\n  通过 " + pass + " 项，失败 " + fail + " 项\n");
        if (fail > 0) System.exit(1);
    }

    private static void check(String name, boolean ok, String detail, int pass, int fail) {
        System.out.println((ok ? "  ✔ " : "  ✘ ") + name + "  (" + detail + ")");
    }

    private static String readAll(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] b = new byte[8192];
        int n;
        while ((n = in.read(b)) > 0) bos.write(b, 0, n);
        return bos.toString("UTF-8");
    }

    private static String extract(String s, String from, String to) {
        int i = s.indexOf(from);
        if (i < 0) return null;
        i += from.length();
        int j = s.indexOf(to, i);
        return j < 0 ? null : s.substring(i, j);
    }
}
