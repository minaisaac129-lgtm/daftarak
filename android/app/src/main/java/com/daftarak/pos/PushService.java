package com.daftarak.pos;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/** Receives FCM messages and shows them as دفترك (own name and icon), not under the browser. */
public class PushService extends FirebaseMessagingService {
    static final String CHANNEL = "df_main";
    static final String PREFS = "df_push";

    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, c.getString(R.string.channel_name), NotificationManager.IMPORTANCE_HIGH);
        nm.createNotificationChannel(ch);
    }

    @Override public void onNewToken(String token) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("token", token).apply();
    }

    @Override public void onMessageReceived(RemoteMessage msg) {
        Map<String, String> d = msg.getData();
        String title = d.get("title"), body = d.get("body"), tag = d.get("tag"), url = d.get("url");
        if (msg.getNotification() != null) {
            if (title == null) title = msg.getNotification().getTitle();
            if (body == null) body = msg.getNotification().getBody();
        }
        if (title == null) title = getString(R.string.app_name);
        if (body == null) body = "";
        show(this, title, body, tag, url);
    }

    static void show(Context c, String title, String body, String tag, String url) {
        ensureChannel(c);
        Uri target = LauncherActivity.safeUrl(url);
        Intent open = new Intent(c, LauncherActivity.class).setAction(Intent.ACTION_VIEW).setData(target)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(c, (tag == null ? 0 : tag.hashCode()), open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.ic_notify)
                .setColor(0xFF0F2744)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pi);
        try {
            NotificationManagerCompat.from(c).notify(tag == null ? "df" : tag, 1, b.build());
        } catch (SecurityException e) { /* notifications not allowed */ }
    }
}
