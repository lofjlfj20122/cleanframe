package com.cleanframe.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * DouyinParser —— 纯 Java 解析器，不依赖任何自建服务。
 *
 * 链路：
 *   1. 分享文案 / 短链 → 手动跟随 302 → 作品 id
 *   2. 匿名注册 ttwid（bytedance 官方公开接口），缓存 30 分钟
 *   3. 拉 www.iesdouyin.com/share/{video|note}/{id}/ 服务端渲染页
 *   4. 从 window._ROUTER_DATA 里取 item_list[0]
 *   5. 用 video.play_addr.uri 拼「无水印」播放地址（playwm → play）
 */
public final class DouyinParser {

    private static final String UA_IPHONE =
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
                    + "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

    private static final Pattern URL_RE = Pattern.compile("https?://[^\\s<>\"'，。；、）)】]+", Pattern.CASE_INSENSITIVE);
    private static final Pattern BARE_RE = Pattern.compile("(?:v|m)\\.douyin\\.com/[A-Za-z0-9_\\-]+");
    private static final Pattern ID_IN_PATH = Pattern.compile("/(?:share/)?(?:video|note|slides|image)/(\\d{8,})");
    private static final Pattern ID_IN_QUERY = Pattern.compile("[?&](?:modal_id|aweme_id|item_ids|vid)=(\\d{8,})");

    private static String ttwid = "";
    private static long ttwidAt = 0L;

    private DouyinParser() {
    }

    /* 对外入口                                                            */

    /**
     * 用 WebView 抓到的 aweme/detail JSON 直接出结果。
     *
     * 抖音在 2026 年把分享页的 SSR 数据和对外开放的 detail 接口都关掉了
     * （_ROUTER_DATA 里没有 videoInfoRes，服务端直连一律 403），
     * 只有真实浏览器会话里页面自己发出的 aweme/detail 还能拿到完整数据。
     * 所以 App 先用一个隐藏 WebView 打开作品页把 JSON 截下来，再走这里。
     */
    public static String parseFromDetailJson(String json) {
        try {
            if (json == null || json.isEmpty()) return error("EMPTY_DETAIL", "没有拿到作品数据");
            JSONObject root = new JSONObject(json);
            JSONObject item = root.optJSONObject("aweme_detail");
            // 偶尔外面还包一层 data
            if (item == null && root.optJSONObject("data") != null) {
                item = root.optJSONObject("data").optJSONObject("aweme_detail");
            }
            if (item == null) return error("NO_DETAIL", "作品数据为空，可能作品已删除或不可见");

            String awemeId = item.optString("aweme_id", "");
            if (awemeId.isEmpty()) return error("NO_ID", "作品数据里没有 id");

            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("elapsedMs", 0);
            out.put("awemeId", awemeId);
            out.put("source", "webview");
            out.put("item", normalize(item, awemeId));
            return out.toString();
        } catch (Exception e) {
            return error("DETAIL_ERROR", "解析作品数据失败：" + e.getMessage());
        }
    }

    /** 输入分享文案或链接；返回形如 {"ok":true,"item":{...}} 的 JSON 字符串 */
    public static String parse(String input) {
        long t0 = System.currentTimeMillis();
        try {
            String text = input == null ? "" : input.trim();
            if (text.isEmpty()) return error("EMPTY", "请先粘贴抖音分享链接");

            String link = firstLink(text);
            String awemeId = "";
            if (text.matches("\\d{15,25}")) {
                awemeId = text;
            } else if (link.isEmpty()) {
                Matcher m = Pattern.compile("/video/(\\d{8,})").matcher(text);
                if (m.find()) awemeId = m.group(1);
                else return error("NO_LINK", "没找到抖音链接，请确认是 v.douyin.com 或 douyin.com 的分享链接");
            }

            String cookie = ensureTtwid(false);

            if (awemeId.isEmpty()) {
                String[] res = resolve(link, cookie);
                awemeId = res[0];
                if (awemeId.isEmpty()) return error("SHORT_FAIL", "短链解析失败，链接可能已失效");
            }

            JSONObject item = null;
            String lastErr = "";
            String[] kinds = {"video", "note", "slides"};
            for (String kind : kinds) {
                try {
                    JSONObject page = fetchShareItem(awemeId, kind, cookie);
                    if (page != null) {
                        item = page;
                        break;
                    }
                } catch (Exception e) {
                    lastErr = e.getMessage() == null ? "unknown" : e.getMessage();
                    if (cookie.isEmpty()) cookie = ensureTtwid(true);
                }
            }
            if (item == null) {
                // 凭证可能过期，换一次再试
                cookie = ensureTtwid(true);
                for (String kind : kinds) {
                    try {
                        JSONObject page = fetchShareItem(awemeId, kind, cookie);
                        if (page != null) {
                            item = page;
                            break;
                        }
                    } catch (Exception e) {
                        lastErr = e.getMessage() == null ? "unknown" : e.getMessage();
                    }
                }
            }
            if (item == null) {
                return error("PARSE_FAIL", "解析失败（" + lastErr + "），请确认作品是公开的");
            }

            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("elapsedMs", System.currentTimeMillis() - t0);
            out.put("awemeId", awemeId);
            out.put("source", "native");
            out.put("item", normalize(item, awemeId));
            return out.toString();
        } catch (Exception e) {
            return error("ERROR", "解析出错：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    private static String error(String code, String msg) {        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("code", code);
            o.put("error", msg);
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"error\"}";
        }
    }

    /* 链接处理                                                            */

    /** 从分享文案里挑出第一条受支持的链接（抖音或快手） */
    static String firstLink(String text) {
        Matcher m = URL_RE.matcher(text);
        while (m.find()) {
            String u = m.group().replaceAll("[.,;:!?，。；：！？]+$", "");
            if (u.contains("douyin.com") || u.contains("iesdouyin.com") || KuaishouParser.isKuaishouUrl(u)) return u;
        }
        m = BARE_RE.matcher(text);
        if (m.find()) {
            String u = m.group();
            if (!u.endsWith("/")) u = u + "/";
            return "https://" + u;
        }
        return "";
    }

    static String idFromUrl(String url) {
        Matcher m = ID_IN_PATH.matcher(url);
        if (m.find()) return m.group(1);
        m = ID_IN_QUERY.matcher(url);
        if (m.find()) return m.group(1);
        return "";
    }

    /**
     * 从任意粘贴内容里拿到作品 id：纯数字直接返回，长链接里抠，
     * 短链则跟随一次 302。
     *
     * 这里**不注册 ttwid**：短链跳转是公开的，302 只要 Location，
     * 带上 cookie 只会多一次网络往返。早期版本每次都先注册一遍，
     * 是打开后"一直转圈"的主要原因之一。
     */
    public static String resolveAwemeId(String text) {
        String raw = text == null ? "" : text.trim();
        if (raw.matches("\\d{15,25}")) return raw;

        String link = firstLink(raw);
        if (link.isEmpty()) {
            Matcher m = Pattern.compile("/video/(\\d{8,})").matcher(raw);
            return m.find() ? m.group(1) : "";
        }
        String id = idFromUrl(link);
        if (!id.isEmpty()) return id;

        // 快手短链不在这里解析
        if (KuaishouParser.isKuaishouUrl(link)) return "";

        return resolve(link, "")[0];
    }

    /** 手动跟随重定向，返回 [awemeId, finalUrl] */
    static String[] resolve(String url, String cookie) {
        String current = url;
        String id = "";
        for (int i = 0; i < 5; i++) {
            id = idFromUrl(current);
            if (!id.isEmpty()) break;
            HttpURLConnection c = null;
            try {
                c = open(current, cookie);
                c.setInstanceFollowRedirects(false);
                int code = c.getResponseCode();
                String loc = c.getHeaderField("Location");
                if (code >= 300 && code < 400 && loc != null) {
                    current = new URL(new URL(current), loc).toString();
                    continue;
                }
                id = idFromUrl(c.getURL().toString());
                break;
            } catch (Exception e) {
                break;
            } finally {
                if (c != null) c.disconnect();
            }
        }
        return new String[]{id, current};
    }

    /* 网络                                                                */

    private static HttpURLConnection open(String url, String cookie) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(12000);
        c.setRequestProperty("User-Agent", UA_IPHONE);
        c.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
        c.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8");
        if (cookie != null && !cookie.isEmpty()) c.setRequestProperty("Cookie", cookie);
        return c;
    }

    /** 只读 302 的 Location，供快手等平台复用 */
    static String httpLocation(String url, String ua) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(8000);
            c.setReadTimeout(10000);
            c.setRequestProperty("User-Agent", ua);
            c.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
            int code = c.getResponseCode();
            String loc = c.getHeaderField("Location");
            return (code >= 300 && code < 400 && loc != null) ? new URL(new URL(url), loc).toString() : "";
        } catch (Exception e) {
            return "";
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** 读取整页文本，供快手等平台复用 */
    static String httpText(String url, String ua, String referer) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(true);
            c.setConnectTimeout(10000);
            c.setReadTimeout(15000);
            c.setRequestProperty("User-Agent", ua);
            c.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9");
            if (referer != null && !referer.isEmpty()) c.setRequestProperty("Referer", referer);
            if (c.getResponseCode() != 200) return "";
            return readAll(c.getInputStream());
        } catch (Exception e) {
            return "";
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** 匿名拿 ttwid（抖音对未登录访客的公开凭证） */
    private static synchronized String ensureTtwid(boolean force) {
        long now = System.currentTimeMillis();
        if (!force && !ttwid.isEmpty() && now - ttwidAt < 30 * 60 * 1000L) {
            return "ttwid=" + ttwid;
        }
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("https://ttwid.bytedance.com/ttwid/union/register/").openConnection();
            c.setConnectTimeout(6000);
            c.setReadTimeout(6000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            String body = "{\"region\":\"cn\",\"aid\":6383,\"needFid\":false,\"service\":\"www.douyin.com\","
                    + "\"union\":true,\"cbUrlProtocol\":\"https\",\"migrate_info\":{\"ticket\":\"\",\"source\":\"node\"}}";
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            c.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = c.getOutputStream()) {
                os.write(bytes);
            }
            c.getResponseCode();
            Map<String, List<String>> headers = c.getHeaderFields();
            for (Map.Entry<String, List<String>> e : headers.entrySet()) {
                if (e.getKey() != null && e.getKey().equalsIgnoreCase("Set-Cookie")) {
                    for (String v : e.getValue()) {
                        Matcher m = Pattern.compile("ttwid=([^;]+)").matcher(v);
                        if (m.find()) {
                            ttwid = m.group(1);
                            ttwidAt = now;
                            return "ttwid=" + ttwid;
                        }
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.disconnect();
        }
        return "";
    }

    /** 拉 share 页并取出 item_list[0] */
    private static JSONObject fetchShareItem(String awemeId, String kind, String cookie) throws Exception {
        String url = "https://www.iesdouyin.com/share/" + kind + "/" + awemeId + "/";
        HttpURLConnection c = null;
        try {
            c = open(url, cookie);
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("Referer", "https://www.douyin.com/");
            int code = c.getResponseCode();
            if (code != 200) throw new Exception("share-http-" + code);
            String html = readAll(c.getInputStream());
            JSONObject data = extractRouterData(html);
            if (data == null) return null;
            JSONObject loader = data.optJSONObject("loaderData");
            if (loader == null) return null;
            java.util.Iterator<String> keys = loader.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                JSONObject page = loader.optJSONObject(key);
                if (page == null) continue;
                JSONObject res = page.optJSONObject("videoInfoRes");
                if (res == null) continue;
                JSONArray list = res.optJSONArray("item_list");
                if (list != null && list.length() > 0) {
                    return list.optJSONObject(0);
                }
            }
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String readAll(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) {
            bos.write(buf, 0, n);
            if (bos.size() > 4 * 1024 * 1024) break;
        }
        return bos.toString("UTF-8");
    }

    /** 从 HTML 中截出 window._ROUTER_DATA 的 JSON 对象 */
    static JSONObject extractRouterData(String html) {
        int at = html.indexOf("window._ROUTER_DATA");
        if (at < 0) return null;
        int start = html.indexOf('{', at);
        if (start < 0) return null;
        int depth = 0;
        boolean inStr = false;
        boolean esc = false;
        int end = -1;
        for (int i = start; i < html.length(); i++) {
            char ch = html.charAt(i);
            if (inStr) {
                if (esc) esc = false;
                else if (ch == '\\') esc = true;
                else if (ch == '"') inStr = false;
                continue;
            }
            if (ch == '"') {
                inStr = true;
            } else if (ch == '{') {
                depth++;
            } else if (ch == '}') {
                depth--;
                if (depth == 0) {
                    end = i;
                    break;
                }
            }
        }
        if (end < 0) return null;
        try {
            return new JSONObject(html.substring(start, end + 1));
        } catch (Exception e) {
            return null;
        }
    }

    /* 规整成前端结构                                                      */

    /** 取图集图片地址：优先无水印的 jpeg 原图，避开 webp 与水印版本 */
    private static String pickImageUrl(JSONArray arr) {
        if (arr == null || arr.length() == 0) return "";
        List<String> urls = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) {
            String u = arr.optString(i, "");
            if (u.startsWith("http") && !u.contains("water")) urls.add(u);
        }
        if (urls.isEmpty()) return "";
        for (String u : urls) {
            if (u.contains("jpeg") || u.contains(".jpg")) return u;
        }
        return urls.get(0);
    }

    private static String pickUrl(JSONArray arr, String... prefer) {
        if (arr == null || arr.length() == 0) return "";
        List<String> urls = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) {
            String u = arr.optString(i, "");
            if (u.startsWith("http")) urls.add(u);
        }
        if (urls.isEmpty()) return "";
        for (String p : prefer) {
            for (String u : urls) {
                if (u.contains(p)) return u;
            }
        }
        return urls.get(0);
    }

    static JSONObject normalize(JSONObject it, String awemeId) {
        try {
            JSONObject out = new JSONObject();
            JSONObject video = it.optJSONObject("video");
            if (video == null) video = new JSONObject();

            JSONObject playAddr = video.optJSONObject("play_addr");
            String playUri = playAddr == null ? "" : playAddr.optString("uri", "");

            JSONArray imagesArr = it.optJSONArray("images");
            List<String> images = new ArrayList<>();
            JSONArray imageSizes = new JSONArray();
            if (imagesArr != null) {
                for (int i = 0; i < imagesArr.length(); i++) {
                    JSONObject img = imagesArr.optJSONObject(i);
                    if (img == null) continue;
                    // 用 url_list（无水印原图）；download_url_list 带 water 水印，不能用
                    String u = pickImageUrl(img.optJSONArray("url_list"));
                    if (u.isEmpty()) continue;
                    images.add(u);
                    JSONObject sz = new JSONObject();
                    sz.put("width", img.optInt("width", 0));
                    sz.put("height", img.optInt("height", 0));
                    imageSizes.put(sz);
                }
            }

            // 图文作品的 play_addr.uri 里是背景音乐 mp3 地址，不能靠它判断作品类型
            int awemeType = it.optInt("aweme_type", 0);
            boolean uriIsVideo = playUri.matches("(?i)^v[0-9a-f]{8,}.*");
            boolean isImages = !images.isEmpty()
                    && (awemeType == 2 || awemeType == 68 || awemeType == 150 || !uriIsVideo);

            String uri = isImages ? "" : playUri;
            String wmUrl = isImages ? "" : pickUrl(playAddr == null ? null : playAddr.optJSONArray("url_list"));
            if (!isImages && wmUrl.isEmpty() && !uri.isEmpty()) wmUrl = playWm(uri, "720p");

            JSONObject author = it.optJSONObject("author");
            JSONObject stats = it.optJSONObject("statistics");

            double durRaw = isImages ? 0 : video.optDouble("duration", 0);
            int dur = (int) Math.round(durRaw > 1000 ? durRaw / 1000 : durRaw);

            String cover = "";
            JSONObject originCover = video.optJSONObject("origin_cover");
            if (originCover != null) cover = pickUrl(originCover.optJSONArray("url_list"));
            if (cover.isEmpty()) {
                JSONObject c = video.optJSONObject("cover");
                if (c != null) cover = pickUrl(c.optJSONArray("url_list"));
            }
            if (cover.isEmpty() && !images.isEmpty()) cover = images.get(0);

            out.put("awemeId", awemeId);
            out.put("type", isImages ? "images" : "video");
            out.put("desc", it.optString("desc", "").trim());
            JSONObject a = new JSONObject();
            a.put("nickname", author == null ? "" : author.optString("nickname", ""));
            a.put("uid", author == null ? "" : author.optString("sec_uid", ""));
            JSONObject av = author == null ? null : author.optJSONObject("avatar_thumb");
            a.put("avatar", av == null ? "" : pickUrl(av.optJSONArray("url_list")));
            out.put("author", a);
            out.put("cover", cover);
            out.put("durationSec", dur);
            out.put("width", isImages && imagesArr != null && imagesArr.length() > 0
                    ? imagesArr.optJSONObject(0).optInt("width", video.optInt("width", 0))
                    : video.optInt("width", 0));
            out.put("height", isImages && imagesArr != null && imagesArr.length() > 0
                    ? imagesArr.optJSONObject(0).optInt("height", video.optInt("height", 0))
                    : video.optInt("height", 0));

            JSONObject st = new JSONObject();
            st.put("digg", stats == null ? 0 : stats.optLong("digg_count", 0));
            st.put("comment", stats == null ? 0 : stats.optLong("comment_count", 0));
            st.put("share", stats == null ? 0 : stats.optLong("share_count", 0));
            st.put("collect", stats == null ? 0 : stats.optLong("collect_count", 0));
            out.put("stats", st);

            JSONObject v = new JSONObject();
            v.put("uri", uri);

            // play_addr.url_list 现在返回的是带水印的 playwm 链接，不能再直接当 cleanUrl。
            // 优先用 bit_rate 档位（真实分辨率的无水印直链）；没有就用 /play/ 接口
            // （把 playwm 换成 play 即为无水印源）；两者都没有才退回原链接。
            String direct = isImages ? "" : pickUrl(playAddr == null ? null : playAddr.optJSONArray("url_list"));
            String hd = isImages ? "" : bestBitRateUrl(video);

            String clean = "";
            if (!hd.isEmpty() && !hd.contains("/playwm/")) clean = hd;
            if (clean.isEmpty() && !direct.isEmpty() && !direct.contains("/playwm/")) clean = direct;
            if (clean.isEmpty()) clean = play(uri, "1080p");
            if (clean.isEmpty()) clean = direct;

            v.put("cleanUrl", clean);
            v.put("watermarkUrl", wmUrl);
            v.put("fallbackUrl", wmUrl.replace("/playwm/", "/play/").replaceAll("ratio=\\d+p", "ratio=1080p"));
            JSONArray ratios = new JSONArray();
            ratios.put("1080p");
            ratios.put("720p");
            v.put("ratios", ratios);
            int vw = video.optInt("width", 0);
            int vh = video.optInt("height", 0);
            v.put("width", vw);
            v.put("height", vh);
            v.put("qualityLabel", vw > 0 && vh > 0 ? Math.min(vw, vh) + "P" : "1080P");
            // 低清档位，给「省流量」用
            v.put("sdUrl", isImages ? "" : pickBitRateUrl(video, false));
            out.put("video", v);

            JSONArray imgs = new JSONArray();
            for (int i = 0; i < images.size(); i++) {
                JSONObject o = new JSONObject();
                o.put("url", images.get(i));
                JSONObject sz = imageSizes.optJSONObject(i);
                o.put("width", sz == null ? 0 : sz.optInt("width", 0));
                o.put("height", sz == null ? 0 : sz.optInt("height", 0));
                imgs.put(o);
            }
            out.put("images", imgs);
            JSONObject music = new JSONObject();
            JSONObject m = it.optJSONObject("music");
            JSONObject mPlay = m == null ? null : m.optJSONObject("play_url");
            music.put("url", mPlay == null ? "" : pickUrl(mPlay.optJSONArray("url_list")));
            music.put("title", m == null ? "" : m.optString("title", ""));
            out.put("music", music);
            return out;
        } catch (Exception e) {
            try {
                return new JSONObject().put("awemeId", awemeId).put("type", "video");
            } catch (Exception ignored) {
                return new JSONObject();
            }
        }
    }

    /**
     * 从 bit_rate 里挑一档真实地址。
     *
     * 每档带 play_addr.width/height，比 gear_name 里的数字可靠；
     * 竖直方向按短边算，竖屏作品的 1080×1920 也算 1080P。
     */
    private static String pickBitRateUrl(JSONObject video, boolean highest) {
        JSONArray rates = video == null ? null : video.optJSONArray("bit_rate");
        if (rates == null || rates.length() == 0) return "";
        String bestUrl = "";
        int bestScore = highest ? -1 : Integer.MAX_VALUE;
        for (int i = 0; i < rates.length(); i++) {
            JSONObject rate = rates.optJSONObject(i);
            if (rate == null) continue;
            JSONObject pa = rate.optJSONObject("play_addr");
            if (pa == null) continue;
            JSONArray list = pa.optJSONArray("url_list");
            String url = pickUrl(list);
            if (url.isEmpty()) continue;
            // 带水印的地址不能当无水印档位
            if (url.contains("/playwm/")) continue;
            int w = pa.optInt("width", 0);
            int h = pa.optInt("height", 0);
            int score = Math.min(w, h);
            if (score <= 0) score = w > 0 ? w : h;
            if (highest ? score > bestScore : (score > 0 && score < bestScore)) {
                bestScore = score;
                bestUrl = url;
            }
        }
        return bestUrl;
    }

    private static String bestBitRateUrl(JSONObject video) {
        return pickBitRateUrl(video, true);
    }

    static String play(String uri, String ratio) {
        if (uri == null || uri.isEmpty()) return "";
        try {
            return "https://aweme.snssdk.com/aweme/v1/play/?line=0&ratio="
                    + URLEncoder.encode(ratio, "UTF-8") + "&video_id=" + URLEncoder.encode(uri, "UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    static String playWm(String uri, String ratio) {
        if (uri == null || uri.isEmpty()) return "";
        try {
            return "https://aweme.snssdk.com/aweme/v1/playwm/?line=0&logo_name=aweme_diversion_search&ratio="
                    + URLEncoder.encode(ratio, "UTF-8") + "&video_id=" + URLEncoder.encode(uri, "UTF-8");
        } catch (Exception e) {
            return "";
        }
    }
}
