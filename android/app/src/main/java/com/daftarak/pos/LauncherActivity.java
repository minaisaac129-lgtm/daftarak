package com.daftarak.pos;

import android.Manifest;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;

/**
 * Same launcher as the PWABuilder build, plus:
 *  - asks Android for the notification permission (first launch, or when the web app opens daftarak://notif)
 *  - gets the FCM token and hands it to the web app in the URL fragment: #dffcm=TOKEN&dfnp=1|0
 *    (a fragment never reaches the server and doesn't change the page cache key)
 */
public class LauncherActivity extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    static final String HOST = "daftarak-eg.com";
    static final String DEFAULT = "https://daftarak-eg.com/app/?src=twa";
    private static final int REQ = 7301;

    private boolean launched = false, waitingSettings = false;
    private String token = null;
    private final Handler handler = new Handler(Looper.getMainLooper());

    static Uri safeUrl(String url) {
        try {
            if (url != null) {
                Uri u = Uri.parse(url);
                if ("https".equals(u.getScheme()) && HOST.equals(u.getHost())) return u;
            }
        } catch (Exception ignored) { }
        return Uri.parse(DEFAULT);
    }

    private SharedPreferences prefs() { return getSharedPreferences(PushService.PREFS, MODE_PRIVATE); }

    @Override protected boolean shouldLaunchImmediately() { return false; }

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (isFinishing()) return;
        token = prefs().getString("token", null);
        Uri data = getIntent() == null ? null : getIntent().getData();
        boolean explicit = data != null && "daftarak".equals(data.getScheme());
        boolean firstTime = !prefs().getBoolean("asked", false);
        boolean enabled = NotificationManagerCompat.from(this).areNotificationsEnabled();

        if (!enabled && (explicit || firstTime)) {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    && (firstTime || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))) {
                prefs().edit().putBoolean("asked", true).apply();
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ);
                return;
            }
            if (explicit) { openNotificationSettings(); return; }
        }
        prefs().edit().putBoolean("asked", true).apply();
        proceed();
    }

    private void openNotificationSettings() {
        Intent i;
        if (Build.VERSION.SDK_INT >= 26) {
            i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
        } else {
            i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
        }
        try { waitingSettings = true; startActivity(i); } catch (Exception e) { waitingSettings = false; proceed(); }
    }

    @Override protected void onResume() {
        super.onResume();
        if (waitingSettings) { waitingSettings = false; proceed(); }
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ) proceed();
    }

    /** Get a fresh FCM token (max 3 s), then open the web app. */
    private void proceed() {
        if (!BuildConfig.HAS_FIREBASE || FirebaseApp.getApps(this).isEmpty()) { go(); return; }
        handler.postDelayed(this::go, 3000);
        try {
            // every native install listens on topic "df_app" (lets us test and reach native installs before the web part ships)
            FirebaseMessaging.getInstance().subscribeToTopic("df_app");
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(t -> {
                if (t.isSuccessful() && t.getResult() != null) {
                    token = t.getResult();
                    prefs().edit().putString("token", token).apply();
                }
                go();
            });
        } catch (Exception e) { go(); }
    }

    private void go() {
        if (launched || isFinishing()) return;
        launched = true;
        handler.removeCallbacksAndMessages(null);
        launchTwa();
    }

    @Override protected Uri getLaunchingUrl() {
        Uri data = getIntent() == null ? null : getIntent().getData();
        Uri base = safeUrl(data == null ? null : data.toString());
        boolean np = NotificationManagerCompat.from(this).areNotificationsEnabled();
        String frag = "dfnp=" + (np ? "1" : "0") + "&dfapp=" + BuildConfig.VERSION_CODE;
        if (token != null && token.matches("[A-Za-z0-9_:\\-]{20,400}")) frag = "dffcm=" + token + "&" + frag;
        return base.buildUpon().encodedFragment(frag).build();
    }
}
