package com.daftarak.pos;

public class Application extends android.app.Application {
    @Override public void onCreate() {
        super.onCreate();
        PushService.ensureChannel(this);
    }
}
