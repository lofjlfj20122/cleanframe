package com.cleanframe.app;

import java.nio.file.Files;
import java.nio.file.Paths;

import org.json.JSONObject;

/**
 * DetailTest —— 验证 WebView 抓到的 aweme/detail JSON 能被正确还原成作品。
 *
 * 这份 JSON 是从真实浏览器会话里抓下来的样本（tmp/fixtures/douyin-detail.json），
 * 用来保证「抖音关掉服务端接口之后」这条新链路的结构始终解析得对。
 */
public final class DetailTest {

    private static int pass = 0;
    private static int fail = 0;

    public static void main(String[] args) throws Exception {
        System.out.println("净帧 · 浏览器取数解析");
        System.out.println("─────────────────────────────");

        String path = args.length > 0 ? args[0] : "tools/fixtures/douyin-detail.json";
        String json = new String(Files.readAllBytes(Paths.get(path)), "UTF-8");

        String out = DouyinParser.parseFromDetailJson(json);
        JSONObject root = new JSONObject(out);

        check("解析成功", root.optBoolean("ok"));
        check("来源标记为 webview", "webview".equals(root.optString("source")));

        JSONObject item = root.optJSONObject("item");
        if (item == null) {
            report();
            return;
        }

        JSONObject video = item.optJSONObject("video");

        check("识别为视频", "video".equals(item.optString("type")), item.optString("type"));
        check("取到作品 id", item.optString("awemeId").length() >= 15, item.optString("awemeId"));
        check("作者名非空", !item.optJSONObject("author").optString("nickname").isEmpty(),
                item.optJSONObject("author").optString("nickname"));
        check("时长合理", item.optInt("durationSec") > 5 && item.optInt("durationSec") < 3600,
                item.optInt("durationSec") + "s");

        String clean = video.optString("cleanUrl");
        check("高清直链是 https", clean.startsWith("https://"), head(clean));
        check("高清直链不含水印域名", !clean.contains("/playwm/"));
        check("清晰度标注 1080P", "1080P".equals(video.optString("qualityLabel")), video.optString("qualityLabel"));

        String sd = video.optString("sdUrl");
        check("省流量档位是另一条地址", !sd.isEmpty() && !sd.equals(clean), head(sd));

        check("图片列表为空", item.optJSONArray("images").length() == 0);
        check("uri 可用于回退", video.optString("uri").startsWith("v0"), video.optString("uri"));

        // 坏数据不能抛异常
        check("空数据返回错误结构", !new JSONObject(DouyinParser.parseFromDetailJson("")).optBoolean("ok"));
        check("非 JSON 返回错误结构", !new JSONObject(DouyinParser.parseFromDetailJson("not json")).optBoolean("ok"));
        check("缺 aweme_detail 返回错误结构",
                !new JSONObject(DouyinParser.parseFromDetailJson("{\"status_code\":2154}")).optBoolean("ok"));

        report();
    }

    private static String head(String s) {
        if (s == null) return "";
        return s.length() > 48 ? s.substring(0, 48) + "…" : s;
    }

    private static void check(String name, boolean ok) {
        check(name, ok, "");
    }

    private static void check(String name, boolean ok, String detail) {
        if (ok) pass++;
        else fail++;
        System.out.println("  " + (ok ? "✔" : "✘") + " " + name + (detail.isEmpty() ? "" : "  (" + detail + ")"));
    }

    private static void report() {
        System.out.println("─────────────────────────────");
        System.out.println("通过 " + pass + " 项，失败 " + fail + " 项");
        if (fail > 0) System.exit(1);
    }
}
