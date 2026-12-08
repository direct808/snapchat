package com.snap.framework.misc;

import android.app.Application;

/** Application context callback looked up by libscplugin through JNI. */
public final class AppContext extends Application {
    private static volatile Application application;

    @Override
    public void onCreate() {
        super.onCreate();
        application = this;
    }

    public static Application get() {
        if (application == null) {
            throw new IllegalStateException("Application has not been initialized");
        }
        return application;
    }
}
