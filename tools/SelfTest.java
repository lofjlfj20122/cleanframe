package com.cleanframe.app;

/**
 * SelfTest —— 桌面 JVM 上跑的真实测试（不需要 Android 设备）
 *
 * 编译运行：
 *   javac -cp json.jar -d out android/app/src/main/java/com/cleanframe/app/{DouyinParser,WebAssets,SelfTest}.java tools/ParserTest.java
 *   java  -cp "out;json.jar" com.cleanframe.app.SelfTest
 */
public final class SelfTest {

    private static int pass = 0;
    private static int fail = 0;

    public static void main(String[] args) throws Exception {
        System.out.println("净帧 · 自测（桌面 JVM）");
        System.out.println("─────────────────────────────");

        testLinks();
        testAssets();
        testPlayUrls();
        testLiveParse(args.length > 0 ? args[0] : "https://v.douyin.com/aAQgycBvBp0/");

        System.out.println("─────────────────────────────");
        System.out.println("通过 " + pass + " 项，失败 " + fail + " 项");
        if (fail > 0) System.exit(1);
    }

    private static void check(String name, boolean ok) {
        check(name, ok, null);
    }

    private static void check(String name, boolean ok, String detail) {
        if (ok) {
            pass++;
            System.out.println("  ✔ " + name + (detail == null ? "" : "  (" + detail + ")"));
        } else {
            fail++;
            System.out.println("  ✘ " + name + (detail == null ? "" : "  (" + detail + ")"));
        }
    }

    private static void testLinks() {
        System.out.println("\n[1] 链接识别");
        String share = "3.21 复制打开抖音，看看【小明的作品】今天的日落 https://v.douyin.com/AbCdEf12/ LwS:/ 01/22";
        check("从整段分享文案取短链", DouyinParser.firstLink(share).equals("https://v.douyin.com/AbCdEf12/"),
                DouyinParser.firstLink(share));
        check("无协议头的短链", DouyinParser.firstLink("v.douyin.com/x9YzW8/").equals("https://v.douyin.com/x9YzW8/"),
                DouyinParser.firstLink("v.douyin.com/x9YzW8/"));
        check("网页链接取 id",
                DouyinParser.idFromUrl("https://www.douyin.com/video/7665930064613199114").equals("7665930064613199114"));
        check("分享页取 id",
                DouyinParser.idFromUrl("https://www.iesdouyin.com/share/video/7665930064613199114/?x=1").equals("7665930064613199114"));
        check("查询参数取 id",
                DouyinParser.idFromUrl("https://www.douyin.com/discover?modal_id=7270409610161294651").equals("7270409610161294651"));
        check("非抖音链接不误判", DouyinParser.firstLink("https://example.com/video/1").isEmpty());
        check("空输入安全", DouyinParser.firstLink("").isEmpty());
    }

    private static void testAssets() {
        System.out.println("\n[2] 内置资源映射");
        check("首页", "index.html".equals(WebAssets.normalize("/www/")));
        check("深层文件", "app.js".equals(WebAssets.normalize("/www/app.js")));
        check("带查询串", "styles.css".equals(WebAssets.normalize("/www/styles.css?v=2")));
        check("防目录穿越", WebAssets.normalize("/www/../../secret") == null);
        check("MIME: js", "application/javascript".equals(WebAssets.mimeOf("app.js")));
        check("MIME: css", "text/css".equals(WebAssets.mimeOf("styles.css")));
        check("MIME: html", "text/html".equals(WebAssets.mimeOf("index.html")));
    }

    private static void testPlayUrls() {
        System.out.println("\n[3] 去水印地址规则");
        String uri = "v0d00fg10000d9hd4fvog65hpvajlnp0";
        String clean = DouyinParser.play(uri, "1080p");
        check("去水印地址用 /play/", clean.contains("/play/?") && !clean.contains("playwm"), clean);
        check("清晰度可调", DouyinParser.play(uri, "720p").contains("ratio=720p"));
        check("空 uri 返回空串", DouyinParser.play("", "1080p").isEmpty());
    }

    private static void testLiveParse(String shareUrl) {
        System.out.println("\n[4] 真实解析（联网）");
        long t0 = System.currentTimeMillis();
        String json = DouyinParser.parse(shareUrl);
        long ms = System.currentTimeMillis() - t0;
        boolean ok = json.contains("\"ok\":true") && json.contains("\"awemeId\"");
        check("解析成功", ok, ms + "ms");
        if (!ok) {
            System.out.println("    返回：" + json.substring(0, Math.min(200, json.length())));
            return;
        }
        check("带无水印地址", json.contains("aweme/v1/play/?"), null);
        check("带封面", json.contains("\"cover\":\"http"), null);
        check("带作者", json.contains("\"nickname\":\""), null);
        // 回归：play_addr.url_list 现在返回 playwm，不能再被当成 cleanUrl
        String clean = json.contains("\"cleanUrl\":\"") ? json.split("\"cleanUrl\":\"")[1].split("\"")[0] : "";
        check("cleanUrl 不含 playwm", !clean.contains("playwm"), clean.substring(0, Math.min(60, clean.length())));
        String type = json.contains("\"type\":\"images\"") ? "images" : "video";
        System.out.println("    作品类型：" + type);
    }
}
