package com.cleanframe.app;

/** 验证图文作品：应当返回 images 类型 + 若干张图片，而不是视频 */
public final class NoteTest {
    public static void main(String[] args) throws Exception {
        String[] ids = args.length > 0 ? args
                : new String[]{"https://www.douyin.com/note/7680883233307342947", "https://www.douyin.com/note/7469411074119322899"};

        int pass = 0;
        int fail = 0;
        for (String id : ids) {
            String json = DouyinParser.parse(id);
            boolean ok = json.contains("\"ok\":true");
            boolean images = json.contains("\"type\":\"images\"");
            int count = countImages(json);
            System.out.println("\n输入 " + id);
            System.out.println("  ok=" + ok + " type.images=" + images + " 图片数=" + count);
            if (ok && images && count > 0) pass++;
            else {
                fail++;
                System.out.println("  返回片段: " + json.substring(0, Math.min(200, json.length())));
            }
            // 打印第一张图
            int i = json.indexOf("\"images\":[");
            if (i > 0) System.out.println("  " + json.substring(i, Math.min(i + 160, json.length())));
        }

        System.out.println("\n图文用例 通过 " + pass + " 项，失败 " + fail + " 项");
        if (fail > 0) System.exit(1);
    }

    private static int countImages(String json) {
        int at = json.indexOf("\"images\":[");
        if (at < 0) return 0;
        int depth = 0;
        int end = -1;
        for (int i = at + 9; i < json.length(); i++) {
            char c = json.charAt(i);
            if (c == '[') depth++;
            else if (c == ']') {
                depth--;
                if (depth == 0) {
                    end = i;
                    break;
                }
            }
        }
        if (end < 0) return 0;
        String arr = json.substring(at + 9, end);
        return arr.split("\"url\"").length - 1;
    }
}
