package xaif;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import android.util.Log;

/**
 * Держит процесс AttOracle живым: сервис с START_STICKY переживает
 * «remove task» (диспетчер задач / Nox) и перезапускается системой после убийства.
 *
 * HTTP-сервер (порт 8799) запускается идемпотентно через MainActivity.startServer() —
 * повторный onStartCommand (в т.ч. после рестарта сервиса) ничего не ломает.
 */
public class AttService extends Service {

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        MainActivity.startServer();
        Log.i(MainActivity.TAG, "AttService: onStartCommand (sticky)");
        return START_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
