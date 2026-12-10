package com.cleanframe.app;

/** 多平台解析验证：抖音视频 / 抖音图文 / 快手视频 */
public final class MultiTest {
    public static void main(String[] args) throws Exception {
        String[][] cases = args.length > 0
                ? new String[][]{{args[0], "any"}}
                : new String[][]{
                        {"https://www.douyin.com/video/7717185394551355385", "video"},
                        {"https://www.douyin.com/note/7680883233307342947", "images"},
                        {"https://v.kuaishou.com/q98sFt", "video"},
                };

        int pass = 0;
        int fail = 0;
        for (String[] c : cases) {
            String url = c[0];
            String expect = c[1];
            long t0 = System.currentTimeMillis();
            String json = KuaishouParser.isKuaishouUrl(DouyinParser.firstLink(url))
                    ? KuaishouParser.parse(url)
                    : DouyinParser.parse(url);
            long ms = System.currentTimeMillis() - t0;

            boolean ok = json.contains("\"ok\":true");
            String type = json.contains("\"type\":\"images\"") ? "images" : "video";
            String platform = json.contains("\"platform\":\"kuaishou\"") ? "kuaishou" : "douyin";
            boolean typeOk = "any".equals(expect) || expect.equals(type);
            boolean good = ok && typeOk;

            System.out.println((good ? "✔ " : "✘ ") + platform + " " + type + " " + ms + "ms  " + url);
            if (ok) {
                System.out.println("   文案: " + cut(get(json, "\"desc\":\""), 34));
                System.out.println("   作者: " + get(json, "\"nickname\":\""));
                System.out.println("   直链: " + cut(get(json, "\"cleanUrl\":\""), 76));
            } else {
                System.out.println("   错误: " + get(json, "\"error\":\""));
            }
            if (good) pass++;
            else fail++;
        }
        System.out.println("\n多平台用例 通过 " + pass + " 项，失败 " + fail + " 项");
        if (fail > 0) System.exit(1);
    }

    private static String get(String s, String key) {
        int i = s.indexOf(key);
        if (i < 0) return "";
        i += key.length();
        int j = s.indexOf('"', i);
        return j < 0 ? "" : s.substring(i, j);
    }

    private static String cut(String s, int n) {
        return s.length() <= n ? s : s.substring(0, n) + "…";
    }
}
