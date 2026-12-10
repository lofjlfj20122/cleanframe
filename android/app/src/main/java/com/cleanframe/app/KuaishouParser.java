package com.cleanframe.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * KuaishouParser —— 快手分享页解析（纯 Java）
 *
 * 链路：v.kuaishou.com 短链 302 → /fw/photo/&lt;id&gt; 页面 → 页面内嵌数据里取视频直链。
 * 快手页面把数据塞在 window.INIT_STATE 的字符串化 JSON 里，这里按字段名取值，
 * 不做完整 JSON 还原，页面小改也不容易整体失效。
 */
public final class KuaishouParser {

    private static final String UA_IPHONE =
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
                    + "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

    private KuaishouParser() {
    }

    public static boolean isKuaishouUrl(String url) {
        String u = url == null ? "" : url.toLowerCase();
        return u.contains("kuaishou.com") || u.contains("kuaishouapp.com")
                || u.contains("chenzhongtech.com") || u.contains("gifshow.com");
    }

    /** 返回与 DouyinParser.parse 相同结构的 JSON */
    public static String parse(String input) {
        long t0 = System.currentTimeMillis();
        try {
            String shareUrl = DouyinParser.firstLink(input);
            if (shareUrl.isEmpty() || !isKuaishouUrl(shareUrl)) {
                return error("NO_LINK", "没找到快手链接");
            }

            String pageUrl = shareUrl;
            String redirect = DouyinParser.httpLocation(shareUrl, UA_IPHONE);
            if (!redirect.isEmpty()) pageUrl = redirect;

            String html = DouyinParser.httpText(pageUrl, UA_IPHONE, "https://www.kuaishou.com/");
            if (html.isEmpty()) return error("KS_HTTP", "快手页面打不开，请稍后再试");

            String norm = html.replaceAll("(?i)\\\\u002F", "/").replace("\\/", "/");

            String photoId = grab(norm, "\"photoId\"\\s*:\\s*\"([A-Za-z0-9_-]{6,})\"");
            if (photoId.isEmpty()) photoId = grab(norm, "/(?:short-video|photo|fw/photo)/([A-Za-z0-9_-]{6,})");

            String caption = grab(norm, "\"caption\"\\s*:\\s*\"([^\"]*)\"");
            caption = caption.replace("\\n", "\n");

            // 视频直链只从 mainMvUrls 里取，避免把封面图当成视频
            List<String> videos = new ArrayList<String>();
            int at = norm.indexOf("\"mainMvUrls\"");
            if (at >= 0) {
                String seg = norm.substring(at, Math.min(at + 8000, norm.length()));
                Matcher m = Pattern.compile("\"url\"\\s*:\\s*\"([^\"]+?\\.(?:mp4|m3u8)[^\"]*)\"").matcher(seg);
                while (m.find()) {
                    String u = m.group(1);
                    if (!videos.contains(u)) videos.add(u);
                }
            }
            if (videos.isEmpty() && photoId.isEmpty()) {
                return error("KS_PARSE", "快手页面里没有作品数据，可能已删除或仅自己可见");
            }

            // 图集：atlas.list 是相对路径，需要拼上 atlas.cdn 里的域名
            List<String> images = new ArrayList<String>();
            int atlas = norm.indexOf("\"atlas\":{");
            if (atlas >= 0) {
                String seg = norm.substring(atlas, Math.min(atlas + 30000, norm.length()));
                String cdn = "p2.a.yximgs.com";
                Matcher cm = Pattern.compile("\"(?:cdnList|cdn)\"\\s*:\\s*\\[?\\s*(?:\\{\\s*\"cdn\"\\s*:\\s*)?\"([a-z0-9.-]+\\.[a-z]{2,})\"").matcher(seg);
                if (cm.find()) cdn = cm.group(1);

                Matcher lm = Pattern.compile("\"list\"\\s*:\\s*\\[([^\\]]*)\\]").matcher(seg);
                if (lm.find()) {
                    Matcher pm = Pattern.compile("\"(/ufile/[^\"]+\\.(?:jpg|jpeg|png|webp))\"").matcher(lm.group(1));
                    while (pm.find()) {
                        String u = "https://" + cdn + pm.group(1);
                        if (!images.contains(u)) images.add(u);
                    }
                }
            }

            String photoType = grab(norm, "\"photoType\"\\s*:\\s*\"([A-Z_]+)\"");
            boolean isAtlas = photoType.matches("(?i).*ATLAS.*|.*SLIDE.*");
            if (isAtlas) videos.clear();
            else images.clear();

            // 封面是对象数组 coverUrls / webpCoverUrls，取第一个 url
            String cover = arrayUrl(norm, "coverUrls");
            if (cover.isEmpty()) cover = arrayUrl(norm, "webpCoverUrls");
            String userName = grab(norm, "\"userName\"\\s*:\\s*\"([^\"]{1,60})\"");
            String avatar = grab(norm, "\"headUrl\"\\s*:\\s*\"([^\"]+)\"");
            long likeCount = num(grab(norm, "\"likeCount\"\\s*:\\s*\"?(\\d+)"));
            long viewCount = num(grab(norm, "\"viewCount\"\\s*:\\s*\"?(\\d+)"));
            long durationMs = num(grab(norm, "\"duration\"\\s*:\\s*(\\d+)"));

            boolean isImages = !images.isEmpty() && videos.isEmpty();
            if (videos.isEmpty() && images.isEmpty()) {
                return error("KS_EMPTY", "这个快手作品没有可直接下载的视频或图片");
            }

            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("elapsedMs", System.currentTimeMillis() - t0);
            out.put("platform", "kuaishou");
            out.put("source", "native");
            out.put("awemeId", photoId);

            JSONObject item = new JSONObject();
            item.put("platform", "kuaishou");
            item.put("awemeId", photoId);
            item.put("type", isImages ? "images" : "video");
            item.put("desc", caption.trim());
            JSONObject a = new JSONObject();
            a.put("nickname", userName);
            a.put("uid", "");
            a.put("avatar", avatar);
            item.put("author", a);
            item.put("cover", cover.isEmpty() && !images.isEmpty() ? images.get(0) : cover);
            item.put("durationSec", isImages ? 0 : (int) Math.round(durationMs / 1000.0));
            item.put("width", 0);
            item.put("height", 0);

            JSONObject st = new JSONObject();
            st.put("digg", likeCount);
            st.put("comment", 0);
            st.put("share", 0);
            st.put("collect", viewCount);
            item.put("stats", st);

            String videoUrl = videos.isEmpty() ? "" : videos.get(0);
            JSONObject v = new JSONObject();
            v.put("uri", "");
            v.put("cleanUrl", videoUrl);
            v.put("watermarkUrl", videoUrl);
            v.put("fallbackUrl", videoUrl);
            JSONArray ratios = new JSONArray();
            ratios.put("source");
            v.put("ratios", ratios);
            v.put("direct", true);
            item.put("video", v);

            JSONArray imgs = new JSONArray();
            for (String u : images) {
                JSONObject o = new JSONObject();
                o.put("url", u);
                imgs.put(o);
            }
            item.put("images", imgs);

            JSONObject music = new JSONObject();
            music.put("url", "");
            music.put("title", "");
            item.put("music", music);

            out.put("item", item);
            return out.toString();
        } catch (Exception e) {
            return error("ERROR", "解析出错：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    private static String grab(String text, String regex) {
        Matcher m = Pattern.compile(regex).matcher(text);
        return m.find() ? m.group(1) : "";
    }

    /** 形如 "coverUrls":[{"cdn":..,"url":"https://..."}]，取第一个 url */
    private static String arrayUrl(String text, String key) {
        int at = text.indexOf("\"" + key + "\"");
        if (at < 0) return "";
        String seg = text.substring(at, Math.min(at + 1200, text.length()));
        Matcher m = Pattern.compile("\"url\"\\s*:\\s*\"(https?:[^\"]+)\"").matcher(seg);
        return m.find() ? m.group(1) : "";
    }

    private static long num(String s) {
        try {
            return Long.parseLong(s);
        } catch (Exception e) {
            return 0;
        }
    }

    private static String error(String code, String msg) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("code", code);
            o.put("error", msg);
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"error\"}";
        }
    }
}
