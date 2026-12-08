package xaif;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.util.Base64;
import android.util.Log;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * AttOracle — HTTP-мост к нативным примитивам libscplugin.so (`xaif.i.f` / `i.b`).
 *
 * Идея (RESEARCH_REPORT.md §7 H6, §9): значения `x-snapchat-att` / `x-snapchat-att-sign`
 * считает обфусцированный arm64-код, который из Node не воспроизвести. Приложение
 * грузит libscplugin.so и отдаёт результаты по HTTP — ts-api шлёт байты, получает
 * настоящие device-значения.
 *
 * Эндпоинты (порт {@value #PORT}):
 * <pre>
 *   GET  /health                              → "ok"
 *   GET  /key                                 → {"len":64,"hex":"...","b64":"..."}
 *   POST /f   body = base64(input)            → base64( xaif.i.f(input) )
 *   POST /b   body = {"in":b64,"key":"str"}   → base64( xaif.i.b(in, key) )
 * </pre>
 *
 * Логи: `adb logcat -s AttOracle`.
 */
public class MainActivity extends Activity {

    static final String TAG = "AttOracle";
    static final int PORT = 8799;

    static volatile ServerSocket server;
    static final AtomicBoolean SERVER_LAUNCHED = new AtomicBoolean(false);

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Сервис с START_STICKY: процесс переживает «remove task» и перезапустится системой
        startService(new Intent(this, AttService.class));
        startServer();
    }

    /** Идемпотентно: сервер стартует один раз на процесс (из activity или сервиса). */
    static void startServer() {
        if (!SERVER_LAUNCHED.compareAndSet(false, true)) return;
        Thread t =
                new Thread(
                        new Runnable() {
                            @Override
                            public void run() {
                                serve();
                            }
                        },
                        "att-oracle");
        t.setDaemon(true);
        t.start();
    }

    static void serve() {
        try {
            System.loadLibrary("scplugin");
            Log.i(TAG, "libscplugin loaded");
        } catch (Throwable e) {
            Log.e(TAG, "loadLibrary(scplugin) failed", e);
        }
        ServerSocket ss;
        try {
            ss = new ServerSocket(PORT);
            server = ss;
        } catch (IOException e) {
            Log.e(TAG, "bind 0.0.0.0:" + PORT + " failed", e);
            return;
        }
        Log.i(TAG, "listening on 0.0.0.0:" + PORT + " (adb forward tcp:" + PORT + " tcp:" + PORT + ")");
        while (!ss.isClosed()) {
            final Socket s;
            try {
                s = ss.accept();
            } catch (IOException e) {
                if (!ss.isClosed()) Log.w(TAG, "accept failed", e);
                break;
            }
            // 4MB стек: i.f() под Houdini глубоко рекурсивит (диагностика SIGSEGV на f2+f3)
            Thread h =
                    new Thread(
                            null,
                            new Runnable() {
                                @Override
                                public void run() {
                                    handle(s);
                                }
                            },
                            "att-conn",
                            4 * 1024 * 1024);
            h.setDaemon(true);
            h.start();
        }
        Log.i(TAG, "server stopped");
    }

    static void handle(Socket s) {
        try {
            s.setSoTimeout(30_000);
            BufferedReader r =
                    new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
            String reqLine = r.readLine();
            if (reqLine == null) return;

            int contentLength = 0;
            String line;
            while ((line = r.readLine()) != null && !line.isEmpty()) {
                int idx = line.indexOf(':');
                if (idx > 0 && line.substring(0, idx).trim().equalsIgnoreCase("content-length")) {
                    contentLength = Integer.parseInt(line.substring(idx + 1).trim());
                }
            }
            char[] buf = new char[Math.max(contentLength, 0)];
            int read = 0;
            while (read < contentLength) {
                int n = r.read(buf, read, contentLength - read);
                if (n < 0) break;
                read += n;
            }
            String body = new String(buf, 0, read);

            String[] parts = reqLine.split(" ");
            String method = parts.length > 0 ? parts[0] : "?";
            String path = parts.length > 1 ? parts[1] : "/";
            String query = "";
            int q = path.indexOf('?');
            if (q >= 0) {
                query = path.substring(q + 1);
                path = path.substring(0, q);
            }

            String status = "200 OK";
            String resp;
            long t0 = System.currentTimeMillis();
            try {
                resp = route(method, path, body, query);
                if (resp == null) {
                    status = "404 Not Found";
                    resp = "unknown route: " + path;
                }
            } catch (Throwable e) {
                status = "500 Error";
                resp = e.toString();
                Log.e(TAG, method + " " + path, e);
            }
            Log.i(TAG, method + " " + path + " -> " + status + " ("
                    + (System.currentTimeMillis() - t0) + "ms) " + brief(resp));

            byte[] rb = resp.getBytes(StandardCharsets.UTF_8);
            String head = "HTTP/1.1 " + status + "\r\n"
                    + "Content-Type: text/plain; charset=utf-8\r\n"
                    + "Content-Length: " + rb.length + "\r\n"
                    + "Connection: close\r\n\r\n";
            OutputStream o = s.getOutputStream();
            o.write(head.getBytes(StandardCharsets.UTF_8));
            o.write(rb);
            o.flush();
        } catch (SocketTimeoutException e) {
            Log.w(TAG, "read timeout");
        } catch (IOException e) {
            Log.w(TAG, "handle failed", e);
        } finally {
            try {
                s.close();
            } catch (IOException ignored) {
                // noop
            }
        }
    }

    /** @return тело ответа или null → 404 */
    static String route(String method, String path, String body, String query) {
        switch (path) {
            case "/health":
                return "ok";
            case "/key": {
                byte[] k = i.key();
                return "{\"len\":" + k.length
                        + ",\"hex\":\"" + hex(k) + "\""
                        + ",\"b64\":\"" + Base64.encodeToString(k, Base64.NO_WRAP) + "\"}";
            }
            case "/f": {
                byte[] in = decode(body);
                byte[] out = i.f(in);
                Log.i(TAG, "/f in=" + in.length + " out=" + (out == null ? "null" : out.length));
                return out == null ? "" : Base64.encodeToString(out, Base64.NO_WRAP);
            }
            case "/b": {
                String inB64 = jsonStr(body, "in");
                String key = jsonStr(body, "key");
                byte[] in = decode(inB64);
                byte[] out = i.b(in, key);
                Log.i(TAG, "/b in=" + in.length + " key=" + key.length()
                        + " out=" + (out == null ? "null" : out.length));
                return out == null ? "" : Base64.encodeToString(out, Base64.NO_WRAP);
            }
            case "/warm": {
                // ?fn=a|c|d|e|g|h — ОДИН вызов (SIGSEGV убивает процесс целиком,
                // поэтому поштучно: сломался → AttService перезапустит → следующий).
                // Без fn — все по порядку (может умереть на первом же).
                String fn = "";
                for (String kv : query.split("&")) {
                    int e = kv.indexOf('=');
                    if (e > 0 && kv.substring(0, e).equals("fn")) fn = kv.substring(e + 1);
                }
                if (fn.isEmpty()) fn = "acdegh";
                StringBuilder sb = new StringBuilder();
                for (char c : fn.toCharArray()) {
                    Log.i(TAG, "warm: " + c);
                    sb.append(c).append("=");
                    try {
                        switch (c) {
                            case 'a': sb.append(len(i.a("w", "w"))); break;
                            case 'b': sb.append(len(i.b("w".getBytes(StandardCharsets.UTF_8), "w"))); break;
                            case 'c': sb.append(str(i.c("w", "w"))); break;
                            case 'd': sb.append(len(i.d("w", "w", 2))); break;
                            case 'e': sb.append(str(i.e("w", "w"))); break;
                            case 'f': sb.append(len(i.f("w".getBytes(StandardCharsets.UTF_8)))); break;
                            case 'g': sb.append(str(i.g("w", "w"))); break;
                            case 'h': sb.append(len(i.h("w", "w"))); break;
                            default: sb.append("?"); break;
                        }
                    } catch (Throwable t) {
                        sb.append("!").append(t.getClass().getSimpleName());
                    }
                    sb.append("; ");
                }
                Log.i(TAG, "warm: done");
                return sb.toString();
            }
            default:
                return null;
        }
    }

    static String len(byte[] b) {
        return b == null ? "null" : b.length + "B";
    }

    static String str(String s) {
        if (s == null) return "null";
        String t = s.length() <= 24 ? s : s.substring(0, 24) + "…";
        return s.length() + "B'" + t.replace('\n', ' ').replace('\r', ' ') + "'";
    }

    static byte[] decode(String body) {
        // android.util.Base64.decode пропускает переводы строк в входе
        return Base64.decode(body.trim(), Base64.DEFAULT);
    }

    /** Примитивный разбор {"...":"..."} — только строковые поля. */
    static String jsonStr(String json, String field) {
        Matcher m = Pattern.compile("\"" + field + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").matcher(json);
        if (!m.find()) return "";
        String s = m.group(1);
        StringBuilder sb = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c != '\\' || i + 1 >= s.length()) {
                sb.append(c);
                continue;
            }
            char e = s.charAt(++i);
            switch (e) {
                case 'n': sb.append('\n'); break;
                case 't': sb.append('\t'); break;
                case 'r': sb.append('\r'); break;
                case 'b': sb.append('\b'); break;
                case 'f': sb.append('\f'); break;
                case 'u':
                    if (i + 4 < s.length()) {
                        sb.append((char) Integer.parseInt(s.substring(i + 1, i + 5), 16));
                        i += 4;
                    }
                    break;
                default: sb.append(e); break;
            }
        }
        return sb.toString();
    }

    static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) sb.append(Character.forDigit((x >> 4) & 0xf, 16)).append(Character.forDigit(x & 0xf, 16));
        return sb.toString();
    }

    static String brief(String s) {
        String oneLine = s.replace('\n', ' ').replace('\r', ' ');
        return oneLine.length() <= 96 ? oneLine : oneLine.substring(0, 96) + "…";
    }
}
