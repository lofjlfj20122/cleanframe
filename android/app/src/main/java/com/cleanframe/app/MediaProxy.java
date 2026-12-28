package com.cleanframe.app;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * MediaProxy —— App 内置的本地 HTTP 服务（纯 Java，可在电脑 JVM 上测试）
 *
 * 把内置页面和视频都放到 127.0.0.1 同源提供。跨域 CDN 地址会被 Chromium 的
 * ORB 拦截（封面正常、时长 0:00、点了不播），同源之后不存在这个问题。
 *
 *   /<token>/xxx        读取 assets
 *   /<token>/api/stream 反向代理 CDN，转发 Range 以支持拖动进度条
 *
 * 只监听回环地址，路径带随机 token，域名走白名单，避免被当作开放代理。
 */
public final class MediaProxy {

    /** 读取内置资源；由外部注入（App 用 AssetManager，测试用文件系统） */
    public interface AssetSource {
        byte[] read(String path);
    }

    private static final String UA =
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 "
                    + "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

    /** 只代理各平台自己的 CDN，避免被当成任意网络代理使用 */
    private static final String[] ALLOWED = {
            // 抖音
            "douyin.com", "iesdouyin.com", "snssdk.com", "amemv.com",
            "douyinvod.com", "douyinpic.com", "byteimg.com", "bytecdn.cn",
            "ibytedtos.com", "zjcdn.com", "bytegoofy.com", "bytedance.com",
            // 快手
            "kuaishou.com", "kuaishouapp.com", "gifshow.com", "kwimgs.com",
            "yximgs.com", "kwaicdn.com", "chenzhongtech.com", "kuaishouzt.com"
    };

    /**
     * 固定首选端口。
     *
     * localStorage 是按 origin（协议+主机+端口）隔离的。以前每次启动都用
     * ServerSocket(0) 拿随机端口，页面 origin 每次都变，设置（主题、开关、
     * 历史记录）下一次打开就全部丢失。固定端口后 origin 稳定，设置才存得住。
     */
    public static final int PREFERRED_PORT = 17837;

    private final AssetSource assets;
    private final String token;
    private final SecureRandom random = new SecureRandom();
    private ServerSocket server;
    private Thread acceptor;
    private volatile boolean running;

    public MediaProxy(AssetSource assets) {
        this.assets = assets;
        this.token = randomToken();
    }

    /* 生命周期                                                            */

    /** 启动并返回实际端口；只绑定 127.0.0.1。先试固定端口，被占用才退回随机端口。 */
    public int start() throws IOException {
        server = bindPreferFixed(PREFERRED_PORT);
        running = true;
        int port = server.getLocalPort();
        acceptor = new Thread(new Runnable() {
            @Override
            public void run() {
                acceptLoop();
            }
        }, "cf-proxy-accept");
        acceptor.setDaemon(true);
        acceptor.start();
        return port;
    }

    private static ServerSocket bindPreferFixed(int preferred) throws IOException {
        InetAddress loopback = InetAddress.getByName("127.0.0.1");
        try {
            ServerSocket s = new ServerSocket();
            s.setReuseAddress(true);
            s.bind(new java.net.InetSocketAddress(loopback, preferred), 16);
            return s;
        } catch (IOException e) {
            // 端口被别的进程占了（或者刚退出还没释放）——退回随机端口，别让 App 起不来
            ServerSocket s = new ServerSocket();
            s.setReuseAddress(true);
            s.bind(new java.net.InetSocketAddress(loopback, 0), 16);
            return s;
        }
    }

    public void stop() {
        running = false;
        try {
            if (server != null) server.close();
        } catch (IOException ignored) {
        }
        server = null;
    }

    public String token() {
        return token;
    }

    /** 页面入口地址 */
    public String pageUrl(int port) {
        return "http://127.0.0.1:" + port + "/" + token + "/index.html";
    }

    /* 连接处理                                                            */

    private void acceptLoop() {
        while (running) {
            try {
                final Socket socket = server.accept();
                Thread t = new Thread(new Runnable() {
                    @Override
                    public void run() {
                        handle(socket);
                    }
                }, "cf-proxy-conn");
                t.setDaemon(true);
                t.start();
            } catch (IOException e) {
                if (!running) return; // 正常关闭
            }
        }
    }

    private void handle(Socket socket) {
        try {
            socket.setSoTimeout(20000);
            InputStream in = new BufferedInputStream(socket.getInputStream());
            OutputStream out = new BufferedOutputStream(socket.getOutputStream());
            try {
                serve(in, out);
            } finally {
                try {
                    out.flush();
                } catch (IOException ignored) {
                }
            }
        } catch (IOException ignored) {
            // 客户端拖进度条会主动断开，属正常现象
        } finally {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    private void serve(InputStream in, OutputStream out) throws IOException {
        String requestLine = readLine(in);
        if (requestLine == null) return;

        String[] parts = requestLine.split(" ");
        if (parts.length < 2) {
            writeError(out, 400, "bad request");
            return;
        }
        String method = parts[0].toUpperCase(Locale.US);
        String target = parts[1];

        Map<String, String> headers = new HashMap<String, String>();
        String line;
        while ((line = readLine(in)) != null && line.length() > 0) {
            int c = line.indexOf(':');
            if (c > 0) {
                headers.put(line.substring(0, c).trim().toLowerCase(Locale.US), line.substring(c + 1).trim());
            }
        }

        int qi = target.indexOf('?');
        String rawPath = qi >= 0 ? target.substring(0, qi) : target;
        String query = qi >= 0 ? target.substring(qi + 1) : "";

        String path;
        try {
            path = URLDecoder.decode(rawPath, "UTF-8");
        } catch (Exception e) {
            writeError(out, 400, "bad path");
            return;
        }

        // token 校验：必须带对前缀
        String prefix = "/" + token;
        if (!path.startsWith(prefix + "/")) {
            writeError(out, 403, "forbidden");
            return;
        }
        String rest = path.substring(prefix.length());

        if (rest.equals("/api/stream")) {
            proxyStream(out, query, headers, method);
            return;
        }

        serveAsset(out, rest, method);
    }

    /* 内置页面                                                            */

    /**
     * 把 URL 路径落成 assets 内的相对路径，挡掉目录穿越。
     *
     * 这一步必须做：URLDecoder 会先把 %2e%2e%2f 还原成 ../，
     * 如果直接拼给 AssetManager，就能读到 assets 之外的文件。
     *
     * @return 合法的相对路径；非法输入返回 null
     */
    static String safeAssetName(String rest) {
        if (rest == null) return null;
        String name = rest;
        while (name.startsWith("/")) name = name.substring(1);
        if (name.isEmpty() || name.endsWith("/")) name += "index.html";

        String normalized = WebAssets.normalize(name);
        if (normalized == null) return null;
        name = normalized;

        // 反斜杠、空字节、盘符在 assets 里都不该出现
        if (name.indexOf('\\') >= 0 || name.indexOf('\0') >= 0) return null;
        if (name.length() > 200) return null;
        for (String seg : name.split("/")) {
            if (seg.isEmpty() || seg.equals("..") || seg.equals(".")) return null;
        }
        return name;
    }

    private void serveAsset(OutputStream out, String rest, String method) throws IOException {
        String name = safeAssetName(rest);
        if (name == null) {
            writeError(out, 400, "bad path");
            return;
        }

        byte[] data = assets.read("www/" + name);
        if (data == null) data = assets.read(name);
        if (data == null) {
            writeError(out, 404, "not found");
            return;
        }

        String mime = mimeOf(name);
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 200 OK\r\n");
        sb.append("Content-Type: ").append(mime).append("\r\n");
        sb.append("Content-Length: ").append(data.length).append("\r\n");
        sb.append("X-Content-Type-Options: nosniff\r\n");
        sb.append("Cache-Control: no-store\r\n");
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes("UTF-8"));
        if (!"HEAD".equals(method)) out.write(data);
    }

    static String mimeOf(String path) {
        String p = path == null ? "" : path.toLowerCase(Locale.US);
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html; charset=utf-8";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json; charset=utf-8";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    /* 视频中转（关键：转发 Range）                                          */

    private void proxyStream(OutputStream out, String query, Map<String, String> reqHeaders, String method)
            throws IOException {
        Map<String, String> q = parseQuery(query);
        String url = q.get("v");
        String range = sanitizeRange(reqHeaders.get("range"));

        if (url == null || url.isEmpty() || !allowed(url)) {
            writeError(out, 403, "bad target");
            return;
        }

        HttpURLConnection conn = null;
        try {
            String current = url;
            int hops = 0;
            while (true) {
                URL u = new URL(current);
                conn = (HttpURLConnection) u.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(25000);
                conn.setRequestProperty("User-Agent", UA);
                conn.setRequestProperty("Referer", "https://www.douyin.com/");
                conn.setRequestProperty("Accept", "*/*");
                if (range != null) conn.setRequestProperty("Range", range);

                int code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    conn = null;
                    if (loc == null || ++hops > 5) {
                        writeError(out, 502, "too many redirects");
                        return;
                    }
                    current = new URL(u, loc).toString();
                    continue;
                }
                if (code != 200 && code != 206) {
                    writeError(out, 502, "upstream " + code);
                    return;
                }

                long length = conn.getContentLength(); // 已是最终响应
                String type = conn.getContentType();
                String contentRange = conn.getHeaderField("Content-Range");

                StringBuilder sb = new StringBuilder();
                sb.append(code == 206 ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
                sb.append("Content-Type: ").append(sanitizeType(type)).append("\r\n");
                if (length >= 0) sb.append("Content-Length: ").append(length).append("\r\n");
                if (contentRange != null) sb.append("Content-Range: ").append(contentRange).append("\r\n");
                sb.append("Accept-Ranges: bytes\r\n");
                sb.append("Cache-Control: no-store\r\n");
                sb.append("X-Content-Type-Options: nosniff\r\n");
                sb.append("Access-Control-Allow-Origin: *\r\n");
                sb.append("Connection: close\r\n\r\n");
                out.write(sb.toString().getBytes("UTF-8"));

                if ("HEAD".equals(method)) return;

                InputStream body = conn.getInputStream();
                byte[] buf = new byte[64 * 1024];
                long remain = length >= 0 ? length : Long.MAX_VALUE;
                int n;
                while (remain > 0 && (n = body.read(buf, 0, (int) Math.min(buf.length, remain))) > 0) {
                    out.write(buf, 0, n);
                    remain -= n;
                }
                return;
            }
        } catch (IOException e) {
            // 客户端提前断开（拖进度条）时不值得再写错误页
            try {
                writeError(out, 502, "upstream error");
            } catch (IOException ignored) {
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    static boolean allowed(String url) {
        String host;
        try {
            host = new URL(url).getHost();
        } catch (Exception e) {
            return false;
        }
        if (host == null) return false;
        String h = host.toLowerCase(Locale.US);
        for (String d : ALLOWED) {
            if (h.equals(d) || h.endsWith("." + d)) return true;
        }
        return false;
    }

    /**
     * 上游的 Content-Type 会被原样写进响应头，必须过滤掉回车换行，
     * 否则构造过的响应头能把后面的内容拆成额外头部（响应拆分）。
     */
    static String sanitizeType(String type) {
        if (type == null || type.isEmpty()) return "video/mp4";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < type.length() && sb.length() < 120; i++) {
            char c = type.charAt(i);
            if (c == '\r' || c == '\n' || c == '\0') continue;
            sb.append(c);
        }
        String out = sb.toString().trim();
        if (out.isEmpty()) return "video/mp4";
        // 只接受 type/subtype[; ...]，别的一律退回安全默认值
        return out.matches("[\\w.+-]+/[\\w.+-]+.*") ? out : "video/mp4";
    }

    /**
     * 转发给上游的 Range 也要过滤：它来自网页请求头，
     * 带换行就会污染我们发出去的上游请求。
     */
    static String sanitizeRange(String range) {
        if (range == null) return null;
        String r = range.trim();
        if (r.length() > 100) return null;
        return r.matches("bytes=\\d*-\\d*") ? r : null;
    }

    /* 小工具                                                              */

    private static String randomToken() {
        byte[] b = new byte[16];
        new SecureRandom().nextBytes(b);
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    static Map<String, String> parseQuery(String query) {
        Map<String, String> map = new HashMap<String, String>();
        if (query == null || query.isEmpty()) return map;
        for (String pair : query.split("&")) {
            if (pair.isEmpty()) continue;
            int eq = pair.indexOf('=');
            String k = eq >= 0 ? pair.substring(0, eq) : pair;
            String v = eq >= 0 ? pair.substring(eq + 1) : "";
            try {
                map.put(URLDecoder.decode(k, "UTF-8"), URLDecoder.decode(v, "UTF-8"));
            } catch (Exception ignored) {
            }
        }
        return map;
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') bos.write(c);
            if (bos.size() > 8192) break;
        }
        if (c == -1 && bos.size() == 0) return null;
        return bos.toString("UTF-8");
    }

    private static void writeError(OutputStream out, int code, String msg) throws IOException {
        byte[] body = ("{\"ok\":false,\"error\":\"" + msg.replace("\"", "'") + "\"}").getBytes("UTF-8");
        String head = "HTTP/1.1 " + code + " " + statusText(code) + "\r\n"
                + "Content-Type: application/json; charset=utf-8\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Connection: close\r\n\r\n";
        out.write(head.getBytes("UTF-8"));
        out.write(body);
    }

    private static String statusText(int code) {
        if (code == 200) return "OK";
        if (code == 206) return "Partial Content";
        if (code == 400) return "Bad Request";
        if (code == 403) return "Forbidden";
        if (code == 404) return "Not Found";
        return "Error";
    }
}
