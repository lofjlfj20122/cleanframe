package com.cleanframe.app;

/** 四种组合验证：抖音视频 / 抖音图文 / 快手视频 / 快手图集 */
public final class MatrixTest {
    public static void main(String[] args) throws Exception {
        String[][] cases = {
                {"https://www.douyin.com/video/7717185394551355385", "douyin", "video"},
                {"https://www.douyin.com/note/7680883233307342947", "douyin", "images"},
                {"https://v.kuaishou.com/q98sFt", "kuaishou", "video"},
                {"https://c.kuaishou.com/fw/photo/3xn9yueguabs5ue?photoId=3xn9yueguabs5ue&subBiz=PHOTO", "kuaishou", "images"},
        };

        int pass = 0;
        int fail = 0;
        for (String[] c : cases) {
            long t0 = System.currentTimeMillis();
            String json = KuaishouParser.isKuaishouUrl(DouyinParser.firstLink(c[0]))
                    ? KuaishouParser.parse(c[0])
                    : DouyinParser.parse(c[0]);
            long ms = System.currentTimeMillis() - t0;

            boolean ok = json.contains("\"ok\":true");
            String type = json.contains("\"type\":\"images\"") ? "images" : "video";
            String platform = json.contains("\"platform\":\"kuaishou\"") ? "kuaishou" : "douyin";
            int imgs = countImages(json);
            boolean hasVideo = !get(json, "\"cleanUrl\":\"").isEmpty();

            boolean good = ok && c[1].equals(platform) && c[2].equals(type)
                    && ("images".equals(type) ? imgs > 0 : hasVideo);
            System.out.println((good ? "✔ " : "✘ ") + platform + " " + type + " 图=" + imgs
                    + " 视频=" + (hasVideo ? "有" : "无") + " " + ms + "ms");
            if (good) pass++;
            else {
                fail++;
                System.out.println("   " + json.substring(0, Math.min(160, json.length())));
            }
        }
        System.out.println("\n组合用例 通过 " + pass + " 项，失败 " + fail + " 项");
        if (fail > 0) System.exit(1);
    }

    private static int countImages(String json) {
        int at = json.indexOf("\"images\":[");
        if (at < 0) return 0;
        int depth = 0;
        for (int i = at + 9; i < json.length(); i++) {
            char ch = json.charAt(i);
            if (ch == '[') depth++;
            else if (ch == ']') {
                depth--;
                if (depth == 0) return json.substring(at + 9, i).split("\"url\"").length - 1;
            }
        }
        return 0;
    }

    private static String get(String s, String key) {
        int i = s.indexOf(key);
        if (i < 0) return "";
        i += key.length();
        int j = s.indexOf('"', i);
        return j < 0 ? "" : s.substring(i, j);
    }
}
