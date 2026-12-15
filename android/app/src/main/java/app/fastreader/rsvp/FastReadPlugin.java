package app.fastreader.rsvp;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Xml;
import android.view.WindowManager;

import androidx.activity.result.ActivityResult;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.xmlpull.v1.XmlPullParser;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.StringReader;
import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import okhttp3.Credentials;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

@CapacitorPlugin(name = "FastRead")
public class FastReadPlugin extends Plugin {

    private static final String PREFS_NAME = "fastread_native_prefs";
    private static final String KEY_FOLDER_URI = "saved_folder_uri";
    private static final String KEY_FOLDER_NAME = "saved_folder_name";
    private static final int MAX_SCAN_DEPTH = 4;
    private static final int MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB safety cap
    private static final int MAX_META_READ_BYTES = 16 * 1024 * 1024; // 16 MB cap for metadata scan

    private final ExecutorService ioExecutor = Executors.newFixedThreadPool(2);
    private JSObject pendingImport = null;
    private volatile boolean volumeKeysEnabled = false;

    @Override
    public void load() {
        super.load();
        Activity activity = getActivity();
        if (activity != null && activity.getIntent() != null) {
            handleIncomingIntent(activity.getIntent(), false);
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent != null) {
            handleIncomingIntent(intent, true);
        }
    }

    public boolean isVolumeKeysEnabled() {
        return volumeKeysEnabled;
    }

    public void notifyVolumeKey(String direction) {
        if (!hasListeners("volumeKey")) return;
        JSObject payload = new JSObject();
        payload.put("direction", direction);
        notifyListeners("volumeKey", payload);
    }

    public boolean notifyBackPressed() {
        if (!hasListeners("backPressed")) return false;
        notifyListeners("backPressed", new JSObject());
        return true;
    }

    @PluginMethod
    public void setVolumeKeysEnabled(PluginCall call) {
        volumeKeysEnabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        call.resolve();
    }

    @PluginMethod
    public void minimizeApp(PluginCall call) {
        Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> activity.moveTaskToBack(true));
        }
        call.resolve();
    }

    @PluginMethod
    public void setStatusBarStyle(PluginCall call) {
        boolean lightBackground = Boolean.TRUE.equals(call.getBoolean("lightBackground", false));
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
                    activity.getWindow(),
                    activity.getWindow().getDecorView()
                );
                if (controller != null) {
                    controller.setAppearanceLightStatusBars(lightBackground);
                    controller.setAppearanceLightNavigationBars(lightBackground);
                }
            } catch (Exception ignored) {
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setStatusBarHidden(PluginCall call) {
        boolean hidden = Boolean.TRUE.equals(call.getBoolean("hidden", false));
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
                    activity.getWindow(),
                    activity.getWindow().getDecorView()
                );
                if (controller != null) {
                    controller.setSystemBarsBehavior(
                        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    );
                    if (hidden) {
                        controller.hide(WindowInsetsCompat.Type.statusBars());
                    } else {
                        controller.show(WindowInsetsCompat.Type.statusBars());
                    }
                }
            } catch (Exception ignored) {
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setScreenBrightness(PluginCall call) {
        Float brightness = call.getFloat("brightness", -1f);
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        final float value = brightness == null ? -1f : brightness;
        activity.runOnUiThread(() -> {
            try {
                WindowManager.LayoutParams lp = activity.getWindow().getAttributes();
                lp.screenBrightness = value < 0f
                    ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
                    : Math.max(0.01f, Math.min(1.0f, value));
                activity.getWindow().setAttributes(lp);
            } catch (Exception ignored) {
            }
            call.resolve();
        });
    }

    private OkHttpClient buildWebDavClient(boolean allowSelfSigned) {
        OkHttpClient.Builder builder = new OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true);

        if (allowSelfSigned) {
            try {
                X509TrustManager trustAll = new X509TrustManager() {
                    @Override
                    public void checkClientTrusted(X509Certificate[] chain, String authType) {}
                    @Override
                    public void checkServerTrusted(X509Certificate[] chain, String authType) {}
                    @Override
                    public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
                };
                SSLContext sslContext = SSLContext.getInstance("TLS");
                sslContext.init(null, new TrustManager[]{trustAll}, new SecureRandom());
                builder.sslSocketFactory(sslContext.getSocketFactory(), trustAll);
                builder.hostnameVerifier((hostname, session) -> true);
            } catch (Exception ignored) {
            }
        }
        return builder.build();
    }

    @PluginMethod
    public void webdavList(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String username = call.getString("username", "");
        String password = call.getString("password", "");
        boolean allowSelfSigned = Boolean.TRUE.equals(call.getBoolean("allowSelfSigned", false));

        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("URL WebDAV-сервера не указан");
            return;
        }
        final String targetUrl = rawUrl.trim().endsWith("/") ? rawUrl.trim() : rawUrl.trim() + "/";

        ioExecutor.execute(() -> {
            try {
                OkHttpClient client = buildWebDavClient(allowSelfSigned);
                String propfindXml = "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
                    + "<d:propfind xmlns:d=\"DAV:\">"
                    + "<d:prop>"
                    + "<d:displayname/>"
                    + "<d:resourcetype/>"
                    + "<d:getcontentlength/>"
                    + "<d:getlastmodified/>"
                    + "</d:prop>"
                    + "</d:propfind>";

                Request.Builder reqBuilder = new Request.Builder()
                    .url(targetUrl)
                    .method("PROPFIND", RequestBody.create(propfindXml, MediaType.parse("application/xml; charset=utf-8")))
                    .header("Depth", "1")
                    .header("User-Agent", "FastRead/1.8");

                if (username != null && !username.isEmpty()) {
                    reqBuilder.header("Authorization", Credentials.basic(username, password != null ? password : "", StandardCharsets.UTF_8));
                }

                try (Response resp = client.newCall(reqBuilder.build()).execute()) {
                    int code = resp.code();
                    if (code == 401 || code == 403) {
                        call.reject("Ошибка авторизации (" + code + "): проверьте логин и пароль");
                        return;
                    }
                    if (code != 207 && (code < 200 || code >= 300)) {
                        call.reject("Сервер вернул ошибку HTTP " + code);
                        return;
                    }
                    ResponseBody body = resp.body();
                    String xmlBody = body != null ? body.string() : "";
                    JSArray items = parseWebDavMultistatus(targetUrl, xmlBody);
                    JSObject result = new JSObject();
                    result.put("items", items);
                    call.resolve(result);
                }
            } catch (Exception e) {
                call.reject("Ошибка WebDAV: " + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()));
            }
        });
    }

    @PluginMethod
    public void webdavDownload(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String username = call.getString("username", "");
        String password = call.getString("password", "");
        boolean allowSelfSigned = Boolean.TRUE.equals(call.getBoolean("allowSelfSigned", false));

        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("URL файла не указан");
            return;
        }
        final String targetUrl = rawUrl.trim();

        ioExecutor.execute(() -> {
            try {
                OkHttpClient client = buildWebDavClient(allowSelfSigned);
                Request.Builder reqBuilder = new Request.Builder()
                    .url(targetUrl)
                    .get()
                    .header("User-Agent", "FastRead/1.8");

                if (username != null && !username.isEmpty()) {
                    reqBuilder.header("Authorization", Credentials.basic(username, password != null ? password : "", StandardCharsets.UTF_8));
                }

                try (Response resp = client.newCall(reqBuilder.build()).execute()) {
                    int code = resp.code();
                    if (code == 401 || code == 403) {
                        call.reject("Ошибка авторизации (" + code + ")");
                        return;
                    }
                    if (!resp.isSuccessful() || resp.body() == null) {
                        call.reject("Не удалось скачать файл (HTTP " + code + ")");
                        return;
                    }

                    ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                    try (InputStream in = resp.body().byteStream()) {
                        byte[] chunk = new byte[16384];
                        int total = 0;
                        int read;
                        while ((read = in.read(chunk)) != -1) {
                            total += read;
                            if (total > MAX_FILE_BYTES) {
                                call.reject("Файл слишком большой (> 50 МБ)");
                                return;
                            }
                            buffer.write(chunk, 0, read);
                        }
                    }

                    String name = extractFileNameFromUrl(targetUrl);
                    JSObject res = new JSObject();
                    res.put("name", name);
                    res.put("base64", Base64.encodeToString(buffer.toByteArray(), Base64.NO_WRAP));
                    call.resolve(res);
                }
            } catch (Exception e) {
                call.reject("Ошибка скачивания: " + (e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName()));
            }
        });
    }

    private JSArray parseWebDavMultistatus(String baseUrl, String xml) throws Exception {
        JSArray arr = new JSArray();
        if (xml == null || xml.trim().isEmpty()) return arr;

        URI baseUri = URI.create(baseUrl);
        String basePathNorm = normalizeDavPath(baseUri.getPath());

        XmlPullParser parser = Xml.newPullParser();
        parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true);
        parser.setInput(new StringReader(xml));

        boolean inResponse = false;
        boolean inResourceType = false;
        String currentTag = null;

        String href = null;
        String displayName = null;
        boolean isDir = false;
        long size = 0L;
        long lastModified = 0L;

        int eventType = parser.getEventType();
        while (eventType != XmlPullParser.END_DOCUMENT) {
            if (eventType == XmlPullParser.START_TAG) {
                String tag = parser.getName();
                if (tag != null) tag = tag.toLowerCase(Locale.ROOT);
                if ("response".equals(tag)) {
                    inResponse = true;
                    href = null;
                    displayName = null;
                    isDir = false;
                    size = 0L;
                    lastModified = 0L;
                } else if (inResponse) {
                    currentTag = tag;
                    if ("resourcetype".equals(tag)) {
                        inResourceType = true;
                    } else if (inResourceType && "collection".equals(tag)) {
                        isDir = true;
                    }
                }
            } else if (eventType == XmlPullParser.TEXT && inResponse && currentTag != null) {
                String text = parser.getText();
                if (text != null) {
                    String trimmed = text.trim();
                    if (!trimmed.isEmpty()) {
                        if ("href".equals(currentTag)) {
                            href = (href == null ? "" : href) + trimmed;
                        } else if ("displayname".equals(currentTag)) {
                            displayName = (displayName == null ? "" : displayName) + trimmed;
                        } else if ("getcontentlength".equals(currentTag)) {
                            try { size = Long.parseLong(trimmed); } catch (Exception ignored) {}
                        } else if ("getlastmodified".equals(currentTag)) {
                            lastModified = parseHttpDate(trimmed);
                        }
                    }
                }
            } else if (eventType == XmlPullParser.END_TAG) {
                String tag = parser.getName();
                if (tag != null) tag = tag.toLowerCase(Locale.ROOT);
                if ("resourcetype".equals(tag)) {
                    inResourceType = false;
                }
                if (tag != null && tag.equals(currentTag)) {
                    currentTag = null;
                }
                if ("response".equals(tag) && inResponse) {
                    inResponse = false;
                    if (href != null && !href.isEmpty()) {
                        try {
                            URI resolved = baseUri.resolve(href);
                            String itemPathNorm = normalizeDavPath(resolved.getPath());
                            // Skip current directory itself
                            if (!itemPathNorm.equals(basePathNorm)) {
                                if (href.endsWith("/")) isDir = true;
                                String name = (displayName != null && !displayName.isEmpty())
                                    ? displayName
                                    : extractFileNameFromUrl(resolved.toString());
                                if (name.endsWith("/")) name = name.substring(0, name.length() - 1);

                                if (!name.isEmpty() && !name.startsWith(".")) {
                                    if (isDir || isSupportedBookFilename(name)) {
                                        JSObject obj = new JSObject();
                                        obj.put("name", name);
                                        obj.put("url", resolved.toString());
                                        obj.put("isDir", isDir);
                                        obj.put("size", size);
                                        obj.put("lastModified", lastModified);
                                        arr.put(obj);
                                    }
                                }
                            }
                        } catch (Exception ignored) {
                        }
                    }
                }
            }
            eventType = parser.next();
        }
        return arr;
    }

    private String normalizeDavPath(String path) {
        if (path == null || path.isEmpty()) return "/";
        String decoded = path;
        try {
            decoded = URLDecoder.decode(path, "UTF-8");
        } catch (Exception ignored) {
        }
        while (decoded.length() > 1 && decoded.endsWith("/")) {
            decoded = decoded.substring(0, decoded.length() - 1);
        }
        return decoded;
    }

    private String extractFileNameFromUrl(String url) {
        try {
            URI u = URI.create(url);
            String path = normalizeDavPath(u.getPath());
            int slash = path.lastIndexOf('/');
            String seg = slash >= 0 ? path.substring(slash + 1) : path;
            return seg.isEmpty() ? "book" : seg;
        } catch (Exception e) {
            return "book";
        }
    }

    private long parseHttpDate(String dateStr) {
        String[] patterns = new String[]{
            "EEE, dd MMM yyyy HH:mm:ss zzz",
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
            "yyyy-MM-dd'T'HH:mm:ssXXX"
        };
        for (String p : patterns) {
            try {
                SimpleDateFormat sdf = new SimpleDateFormat(p, Locale.US);
                sdf.setTimeZone(TimeZone.getTimeZone("GMT"));
                Date d = sdf.parse(dateStr);
                if (d != null) return d.getTime();
            } catch (Exception ignored) {
            }
        }
        return 0L;
    }

    private void handleIncomingIntent(Intent intent, boolean emitEvent) {
        String action = intent.getAction();
        if (action == null) return;

        if (Intent.ACTION_VIEW.equals(action)) {
            Uri uri = intent.getData();
            if (uri != null) {
                processIncomingFileUri(uri, emitEvent);
            }
        } else if (Intent.ACTION_SEND.equals(action)) {
            Uri streamUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (streamUri != null) {
                processIncomingFileUri(streamUri, emitEvent);
                return;
            }
            String sharedText = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (sharedText != null && !sharedText.trim().isEmpty()) {
                JSObject payload = new JSObject();
                payload.put("kind", "text");
                payload.put("text", sharedText);
                String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
                if (subject != null && !subject.trim().isEmpty()) {
                    payload.put("title", subject.trim());
                }
                deliverImport(payload, emitEvent);
            }
        }
    }

    private void processIncomingFileUri(Uri uri, boolean emitEvent) {
        ioExecutor.execute(() -> {
            try {
                JSObject fileObj = readUriToBase64(uri);
                fileObj.put("kind", "file");
                deliverImport(fileObj, emitEvent);
            } catch (Exception e) {
                JSObject err = new JSObject();
                err.put("kind", "error");
                err.put("message", e.getMessage() != null ? e.getMessage() : "Не удалось прочитать файл");
                deliverImport(err, emitEvent);
            }
        });
    }

    private synchronized void deliverImport(JSObject payload, boolean emitEvent) {
        if (emitEvent && hasListeners("incomingImport")) {
            notifyListeners("incomingImport", payload);
        } else {
            pendingImport = payload;
        }
    }

    @PluginMethod
    public synchronized void getPendingImport(PluginCall call) {
        JSObject result = new JSObject();
        if (pendingImport != null) {
            result.put("item", pendingImport);
            pendingImport = null;
        } else {
            result.put("item", JSObject.NULL);
        }
        call.resolve(result);
    }

    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            if (enabled) {
                activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void pickBookFolder(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        startActivityForResult(call, intent, "onFolderPicked");
    }

    @ActivityCallback
    private void onFolderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("Выбор папки отменён");
            return;
        }

        Uri treeUri = result.getData().getData();
        if (treeUri == null) {
            call.reject("Не удалось получить URI папки");
            return;
        }

        Context ctx = getContext();
        try {
            ctx.getContentResolver().takePersistableUriPermission(
                treeUri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            );
        } catch (SecurityException ignored) {
        }

        String folderName = extractFolderDisplayName(treeUri);
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
            .putString(KEY_FOLDER_URI, treeUri.toString())
            .putString(KEY_FOLDER_NAME, folderName)
            .apply();

        JSObject ret = new JSObject();
        ret.put("uri", treeUri.toString());
        ret.put("name", folderName);
        call.resolve(ret);
    }

    @PluginMethod
    public void getSavedFolder(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String uri = prefs.getString(KEY_FOLDER_URI, null);
        String name = prefs.getString(KEY_FOLDER_NAME, null);
        JSObject ret = new JSObject();
        ret.put("uri", uri != null ? uri : JSObject.NULL);
        ret.put("name", name != null ? name : JSObject.NULL);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearSavedFolder(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().remove(KEY_FOLDER_URI).remove(KEY_FOLDER_NAME).apply();
        call.resolve();
    }

    @PluginMethod
    public void scanFolder(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String uriStr = call.getString("uri", prefs.getString(KEY_FOLDER_URI, null));
        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("Папка не выбрана");
            return;
        }

        Uri treeUri = Uri.parse(uriStr);
        ioExecutor.execute(() -> {
            try {
                List<JSObject> found = new ArrayList<>();
                String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
                scanDocumentTree(getContext().getContentResolver(), treeUri, rootDocId, "", 0, found);

                Collections.sort(found, (a, b) -> {
                    long ta = a.optLong("lastModified", 0);
                    long tb = b.optLong("lastModified", 0);
                    return Long.compare(tb, ta);
                });

                JSArray filesArray = new JSArray();
                for (JSObject item : found) {
                    filesArray.put(item);
                }

                JSObject res = new JSObject();
                res.put("files", filesArray);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Ошибка сканирования папки: " + e.getMessage());
            }
        });
    }

    /**
     * Fast native metadata + cover thumbnail extractor for folder browsing (EPUB, FB2, FB2.ZIP).
     */
    @PluginMethod
    public void extractBookMeta(PluginCall call) {
        String uriStr = call.getString("uri");
        String filename = call.getString("name", "");
        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("URI не указан");
            return;
        }

        Uri uri = Uri.parse(uriStr);
        ioExecutor.execute(() -> {
            try {
                JSObject meta = extractMetadataFromUri(uri, filename);
                call.resolve(meta);
            } catch (Exception e) {
                JSObject empty = new JSObject();
                call.resolve(empty);
            }
        });
    }

    private JSObject extractMetadataFromUri(Uri uri, String filename) throws Exception {
        String lower = filename.toLowerCase(Locale.ROOT);
        ContentResolver resolver = getContext().getContentResolver();

        if (lower.endsWith(".epub")) {
            return extractEpubMeta(resolver, uri);
        }
        if (lower.endsWith(".fb2.zip") || lower.endsWith(".fbz")) {
            return extractFb2ZipMeta(resolver, uri);
        }
        if (lower.endsWith(".fb2")) {
            byte[] data = readLimitedBytes(resolver, uri, MAX_META_READ_BYTES);
            return extractFb2BytesMeta(data);
        }
        return new JSObject();
    }

    private JSObject extractEpubMeta(ContentResolver resolver, Uri uri) throws Exception {
        String opfXml = null;
        String opfDir = "";
        Map<String, byte[]> imageEntries = new HashMap<>();

        try (InputStream is = resolver.openInputStream(uri);
             ZipInputStream zis = new ZipInputStream(is)) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                if (entry.isDirectory()) continue;
                String name = entry.getName();
                String lower = name.toLowerCase(Locale.ROOT);
                if (lower.endsWith(".opf")) {
                    byte[] bytes = readStreamBytes(zis, 512 * 1024);
                    opfXml = decodeXmlBytes(bytes);
                    int slash = name.lastIndexOf('/');
                    opfDir = slash >= 0 ? name.substring(0, slash + 1) : "";
                } else if (isImageFilename(lower) && imageEntries.size() < 25) {
                    // Only buffer reasonably sized images (< 4 MB) to find cover in one pass
                    byte[] imgBytes = readStreamBytes(zis, 4 * 1024 * 1024);
                    if (imgBytes.length > 0) {
                        imageEntries.put(name.toLowerCase(Locale.ROOT), imgBytes);
                    }
                }
            }
        }

        JSObject res = new JSObject();
        if (opfXml == null) return res;

        String title = matchTagText(opfXml, "(?:dc:)?title");
        String author = matchTagText(opfXml, "(?:dc:)?creator");
        if (title != null) res.put("title", title);
        if (author != null) res.put("author", author);

        // Locate cover image href from OPF
        String coverHref = findEpubCoverHref(opfXml);
        byte[] coverBytes = null;
        if (coverHref != null) {
            String full = (opfDir + coverHref).replaceAll("/+", "/").toLowerCase(Locale.ROOT);
            coverBytes = imageEntries.get(full);
            if (coverBytes == null) {
                String targetBase = coverHref.contains("/")
                    ? coverHref.substring(coverHref.lastIndexOf('/') + 1).toLowerCase(Locale.ROOT)
                    : coverHref.toLowerCase(Locale.ROOT);
                for (Map.Entry<String, byte[]> e : imageEntries.entrySet()) {
                    if (e.getKey().endsWith(targetBase)) {
                        coverBytes = e.getValue();
                        break;
                    }
                }
            }
        }
        // Fallback: any image entry with "cover" in its filename
        if (coverBytes == null) {
            for (Map.Entry<String, byte[]> e : imageEntries.entrySet()) {
                if (e.getKey().contains("cover")) {
                    coverBytes = e.getValue();
                    break;
                }
            }
        }

        if (coverBytes != null) {
            String dataUrl = encodeThumbnailDataUrl(coverBytes);
            if (dataUrl != null) res.put("coverDataUrl", dataUrl);
        }

        return res;
    }

    private String findEpubCoverHref(String opfXml) {
        // 1. EPUB3 properties="cover-image"
        Pattern epub3 = Pattern.compile("<(?:opf:)?item\\b[^>]*properties=[\"'][^\"']*cover-image[^\"']*[\"'][^>]*>", Pattern.CASE_INSENSITIVE);
        Matcher m3 = epub3.matcher(opfXml);
        if (m3.find()) {
            String href = extractAttr(m3.group(), "href");
            if (href != null) return href;
        }

        // 2. EPUB2 <meta name="cover" content="cover-id"/>
        Pattern metaCover = Pattern.compile("<(?:opf:)?meta\\b[^>]*name=[\"']cover[\"'][^>]*>", Pattern.CASE_INSENSITIVE);
        Matcher m2 = metaCover.matcher(opfXml);
        String coverId = null;
        if (m2.find()) {
            coverId = extractAttr(m2.group(), "content");
        }
        if (coverId != null && !coverId.isEmpty()) {
            Pattern itemById = Pattern.compile("<(?:opf:)?item\\b[^>]*id=[\"']" + Pattern.quote(coverId) + "[\"'][^>]*>", Pattern.CASE_INSENSITIVE);
            Matcher mi = itemById.matcher(opfXml);
            if (mi.find()) {
                String href = extractAttr(mi.group(), "href");
                if (href != null) return href;
            }
        }
        return null;
    }

    private JSObject extractFb2ZipMeta(ContentResolver resolver, Uri uri) throws Exception {
        try (InputStream is = resolver.openInputStream(uri);
             ZipInputStream zis = new ZipInputStream(is)) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                if (!entry.isDirectory() && entry.getName().toLowerCase(Locale.ROOT).endsWith(".fb2")) {
                    byte[] data = readStreamBytes(zis, MAX_META_READ_BYTES);
                    return extractFb2BytesMeta(data);
                }
            }
        }
        return new JSObject();
    }

    private JSObject extractFb2BytesMeta(byte[] data) {
        JSObject res = new JSObject();
        if (data == null || data.length == 0) return res;

        String xml = decodeXmlBytes(data);
        int descEnd = xml.indexOf("</description>");
        String head = descEnd > 0 ? xml.substring(0, Math.min(xml.length(), descEnd + 14)) : xml.substring(0, Math.min(xml.length(), 16384));

        String title = matchTagText(head, "book-title");
        if (title != null) res.put("title", title);

        String first = matchTagText(head, "first-name");
        String last = matchTagText(head, "last-name");
        StringBuilder author = new StringBuilder();
        if (first != null) author.append(first);
        if (last != null) {
            if (author.length() > 0) author.append(" ");
            author.append(last);
        }
        if (author.length() > 0) res.put("author", author.toString());

        // Find coverpage image id
        Pattern coverBlock = Pattern.compile("<coverpage[^>]*>(.*?)</coverpage>", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
        Matcher cm = coverBlock.matcher(head);
        if (cm.find()) {
            String href = extractAttr(cm.group(1), "href");
            if (href != null) {
                String binId = href.startsWith("#") ? href.substring(1) : href;
                if (!binId.isEmpty()) {
                    Pattern binPattern = Pattern.compile(
                        "<binary\\b[^>]*id=[\"']" + Pattern.quote(binId) + "[\"'][^>]*>(.*?)</binary>",
                        Pattern.CASE_INSENSITIVE | Pattern.DOTALL
                    );
                    Matcher bm = binPattern.matcher(xml);
                    if (bm.find()) {
                        String b64 = bm.group(1).replaceAll("\\s+", "");
                        try {
                            byte[] imgBytes = Base64.decode(b64, Base64.DEFAULT);
                            String dataUrl = encodeThumbnailDataUrl(imgBytes);
                            if (dataUrl != null) res.put("coverDataUrl", dataUrl);
                        } catch (Exception ignored) {
                        }
                    }
                }
            }
        }

        return res;
    }

    private String encodeThumbnailDataUrl(byte[] imageBytes) {
        try {
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.length, opts);
            if (opts.outWidth <= 0 || opts.outHeight <= 0) return null;

            int sample = 1;
            int targetW = 160;
            while (opts.outWidth / (sample * 2) >= targetW) {
                sample *= 2;
            }

            BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
            decodeOpts.inSampleSize = sample;
            Bitmap bmp = BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.length, decodeOpts);
            if (bmp == null) return null;

            int w = bmp.getWidth();
            int h = bmp.getHeight();
            if (w > 180) {
                int newH = Math.max(1, Math.round((float) h * 180f / w));
                Bitmap scaled = Bitmap.createScaledBitmap(bmp, 180, newH, true);
                if (scaled != bmp) bmp.recycle();
                bmp = scaled;
            }

            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, 76, out);
            bmp.recycle();
            return "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
        }
    }

    private String matchTagText(String xml, String tagRegex) {
        Pattern p = Pattern.compile("<" + tagRegex + "\\b[^>]*>(.*?)</" + tagRegex + ">", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
        Matcher m = p.matcher(xml);
        if (!m.find()) return null;
        String text = m.group(1)
            .replaceAll("<[^>]+>", " ")
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replaceAll("\\s+", " ")
            .trim();
        return text.isEmpty() ? null : text;
    }

    private String extractAttr(String tag, String attrName) {
        Pattern p = Pattern.compile("(?:[a-zA-Z0-9_-]+:)?" + attrName + "\\s*=\\s*[\"']([^\"']+)[\"']", Pattern.CASE_INSENSITIVE);
        Matcher m = p.matcher(tag);
        return m.find() ? m.group(1).trim() : null;
    }

    private boolean isImageFilename(String lower) {
        return lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".png") || lower.endsWith(".webp");
    }

    private String decodeXmlBytes(byte[] bytes) {
        int headLen = Math.min(bytes.length, 512);
        String ascii = new String(bytes, 0, headLen, StandardCharsets.ISO_8859_1);
        Matcher m = Pattern.compile("encoding=[\"']([^\"']+)[\"']", Pattern.CASE_INSENSITIVE).matcher(ascii);
        if (m.find()) {
            try {
                return new String(bytes, Charset.forName(m.group(1)));
            } catch (Exception ignored) {
            }
        }
        return new String(bytes, StandardCharsets.UTF_8);
    }

    private byte[] readLimitedBytes(ContentResolver resolver, Uri uri, int maxBytes) throws Exception {
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) return new byte[0];
            return readStreamBytes(in, maxBytes);
        }
    }

    private byte[] readStreamBytes(InputStream in, int maxBytes) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int total = 0;
        int read;
        while ((read = in.read(buf)) != -1) {
            total += read;
            if (total > maxBytes) break;
            out.write(buf, 0, read);
        }
        return out.toByteArray();
    }

    private void scanDocumentTree(
        ContentResolver resolver,
        Uri treeUri,
        String parentDocId,
        String relPrefix,
        int depth,
        List<JSObject> out
    ) {
        if (depth > MAX_SCAN_DEPTH) return;

        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] projection = new String[]{
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED
        };

        try (Cursor cursor = resolver.query(childrenUri, projection, null, null, null)) {
            if (cursor == null) return;
            while (cursor.moveToNext()) {
                String docId = cursor.getString(0);
                String name = cursor.getString(1);
                String mime = cursor.getString(2);
                long size = cursor.isNull(3) ? 0 : cursor.getLong(3);
                long lastMod = cursor.isNull(4) ? 0 : cursor.getLong(4);

                if (name == null || name.startsWith(".")) continue;

                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    String nextPrefix = relPrefix.isEmpty() ? name : relPrefix + "/" + name;
                    scanDocumentTree(resolver, treeUri, docId, nextPrefix, depth + 1, out);
                } else if (isSupportedBookFilename(name)) {
                    Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                    JSObject item = new JSObject();
                    item.put("uri", docUri.toString());
                    item.put("name", name);
                    item.put("size", size);
                    item.put("lastModified", lastMod);
                    item.put("relativePath", relPrefix);
                    out.add(item);
                }
            }
        } catch (Exception ignored) {
        }
    }

    private boolean isSupportedBookFilename(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        return lower.endsWith(".fb2")
            || lower.endsWith(".fb2.zip")
            || lower.endsWith(".fbz")
            || lower.endsWith(".epub")
            || lower.endsWith(".mobi")
            || lower.endsWith(".azw")
            || lower.endsWith(".azw3")
            || lower.endsWith(".kf8")
            || lower.endsWith(".txt")
            || lower.endsWith(".docx");
    }

    @PluginMethod
    public void readContentUri(PluginCall call) {
        String uriStr = call.getString("uri");
        if (uriStr == null || uriStr.isEmpty()) {
            call.reject("URI файла не указан");
            return;
        }

        Uri uri = Uri.parse(uriStr);
        ioExecutor.execute(() -> {
            try {
                JSObject res = readUriToBase64(uri);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Не удалось прочитать файл: " + e.getMessage());
            }
        });
    }

    private JSObject readUriToBase64(Uri uri) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        String name = queryDisplayName(resolver, uri);

        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) {
                throw new IllegalStateException("Не удалось открыть поток файла");
            }
            byte[] chunk = new byte[16384];
            int total = 0;
            int read;
            while ((read = in.read(chunk)) != -1) {
                total += read;
                if (total > MAX_FILE_BYTES) {
                    throw new IllegalStateException("Файл слишком большой (> 50 МБ)");
                }
                buffer.write(chunk, 0, read);
            }
        }

        String b64 = Base64.encodeToString(buffer.toByteArray(), Base64.NO_WRAP);
        JSObject res = new JSObject();
        res.put("name", name);
        res.put("base64", b64);
        return res;
    }

    private String queryDisplayName(ContentResolver resolver, Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String n = cursor.getString(0);
                if (n != null && !n.trim().isEmpty()) return n;
            }
        } catch (Exception ignored) {
        }
        String last = uri.getLastPathSegment();
        if (last != null && !last.trim().isEmpty()) {
            int slash = last.lastIndexOf('/');
            return slash >= 0 ? last.substring(slash + 1) : last;
        }
        return "document";
    }

    private String extractFolderDisplayName(Uri treeUri) {
        try {
            String docId = DocumentsContract.getTreeDocumentId(treeUri);
            if (docId != null) {
                int colon = docId.indexOf(':');
                String clean = colon >= 0 ? docId.substring(colon + 1) : docId;
                if (!clean.isEmpty()) return clean;
            }
        } catch (Exception ignored) {
        }
        return "Папка книг";
    }
}
