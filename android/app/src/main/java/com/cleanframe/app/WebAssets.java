package com.cleanframe.app;

/**
 * WebAssets —— 内置网页的路径规范化与 MIME 判定（纯 Java，可在电脑 JVM 上测试）
 *
 * 页面通过虚拟域名 appassets.androidplatform.net/www/... 读取 assets，
 * 这里负责把 URL 路径落成 assets 内的相对路径，并挡住目录穿越。
 */
public final class WebAssets {

    public static final String HOST = "appassets.androidplatform.net";
    public static final String PREFIX = "www";

    private WebAssets() {
    }

    /**
     * /www/index.html -> index.html；/www/ -> index.html；/../../etc/passwd -> null
     *
     * @return assets 内相对路径；非法输入返回 null
     */
    public static String normalize(String urlPath) {
        if (urlPath == null) return null;
        String p = urlPath.trim();
        int q = p.indexOf('?');
        if (q >= 0) p = p.substring(0, q);
        int h = p.indexOf('#');
        if (h >= 0) p = p.substring(0, h);
        while (p.startsWith("/")) p = p.substring(1);
        if (p.startsWith(PREFIX + "/")) p = p.substring(PREFIX.length() + 1);
        else if (p.equals(PREFIX)) p = "";
        if (p.isEmpty()) return "index.html";

        // 目录穿越防护
        for (String seg : p.split("/")) {
            if (seg.equals("..")) return null;
        }
        while (p.contains("//")) p = p.replace("//", "/");
        return p;
    }

    public static String mimeOf(String path) {
        String p = path == null ? "" : path.toLowerCase();
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".ico")) return "image/x-icon";
        if (p.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }
}
