# att-app — Android HTTP-оракул к libscplugin.so

Минимальное Android-приложение, которое грузит **тот же `libscplugin.so`** из
Snapchat APK и отдаёт по HTTP настоящие значения нативных примитивов
`xaif.i.f` / `xaif.i.b` — те самые device-bound `x-snapchat-att` /
`x-snapchat-att-sign`, которые из Node не воспроизвести
(RESEARCH_REPORT.md §7 H6, §9).

```
ts-api (Node, probe14)                     Android (телефон)
  g4y{f2=path,f3=2,...} → bytes ─POST /f─►  xaif.i.f(bytes)  → payload
                        ◄────────────────
  payload + key64(hex)   ─POST /b─►  xaif.i.b(payload, key) → sign
  x-snapchat-att / -att-sign в RegisterWithUsernamePassword → сервер
```

## Эндпоинты (порт 8799)

| Метод | Путь | Тело | Ответ |
|-------|------|------|-------|
| GET | `/health` | — | `ok` |
| GET | `/key` | — | `{"len":64,"hex":"…","b64":"…"}` — static key64 |
| POST | `/f` | base64(input) | base64( `xaif.i.f(input)` ) |
| POST | `/b` | `{"in":b64,"key":"str"}` | base64( `xaif.i.b(in, key)` ) |

## Сборка (без gradle)

```powershell
powershell -ExecutionPolicy Bypass -File setup-toolchain.ps1   # один раз: JDK17 + SDK
powershell -ExecutionPolicy Bypass -File build.ps1             # → att-oracle.apk
```

Цепочка: `javac → d8 → aapt2 link → jar (dex+jni) → zipalign → apksigner`.
`.so` лежат в `app/src/main/jniLibs/{arm64-v8a,armeabi-v7a}/libscplugin.so`
(копии из APK 14.33.1.0).

## Установка и запуск

```powershell
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb install -r att-oracle.apk
& $adb shell am start -n com.snap.attoracle/xaif.MainActivity
& $adb forward tcp:8799 tcp:8799        # Node на ПК видит порт устройства
& $adb logcat -s AttOracle              # логи запросов
```

Сервер живёт в процессе приложения, но не умирает при удалении задачи:
`AttService` (START_STICKY) держит процесс, в манифесте `launchMode="singleTask"`.

## Запуск в Nox

Nox использует ARM-трансляцию. Проверено на запущенном Nox Android 9:
процесс x86_64, библиотека `arm64-v8a` под Houdini. Выбранная ABI зависит
от экземпляра Nox; не следует считать, что всегда используется `armeabi-v7a`.
Фактический порт смотрите через `nox_adb.exe devices -l` (при проверке — `62025`).

```powershell
$nadb = "D:\Program Files\Nox\bin\nox_adb.exe"   # или platform-tools adb
& $nadb connect 127.0.0.1:62001                   # дефолтный порт Nox
& $nadb install -r att-oracle.apk
& $nadb shell am start -n com.snap.attoracle/xaif.MainActivity
& $nadb forward tcp:8799 tcp:8799
```

Важно:adb Nox (1.0.36) и platform-tools (1.0.41) дерутся за порт 5037 —
используйте один и тот же бинарник. ADB-сервер может умирать после выхода из
shell — держите фоновый цикл `connect`+`forward` (или повторяйте команды).

По LAN (реальный телефон в той же Wi-Fi): `http://<ip-телефона>:8799`
(сервер слушает 0.0.0.0) → `ATT_ORACLE=http://<ip>:8799 npm run probe14` (в `ts-api`).

## Проверка в 10 секунд

```powershell
curl.exe http://127.0.0.1:8799/health     # → ok
curl.exe http://127.0.0.1:8799/key        # → key64
node smoke-test.mjs                     # из att-app: /f + /b, повторы и параллельные запросы
```

`/health` проверяет только HTTP-сервер. Полная локальная проверка —
`smoke-test.mjs`: четыре формы входного protobuf, 12 пар payload/подпись,
проверка base64 и доступности сервера после запросов. Внешних запросов к Snapchat нет.

## Java-зависимости нативной библиотеки

`libscplugin.so` ищет через JNI не только `xaif.i`, но и
`com.snap.framework.misc.AppContext.get()` и методы `a()` в `ln.czws`,
`rsv.het`, `wasf.bcj`, `yak.aqt`, `boxo.iv`. Без этих классов инициализация
JNI-кэша не завершается; `/f` падает на пустом method ID
(`SIGSEGV` в `GetMethodShorty` / Houdini).

`AppContext` зарегистрирован как Application и возвращает настоящий контекст
att-app. Остальные callbacks представляют отсутствующее состояние Snapchat:
идентификатор установки и геолокация — `null`, два runtime-счётчика — `0`,
снимок сенсоров — пустой массив. Это минимальная совместимость для отдельного
приложения, а не воспроизведение состояния установленного Snapchat.
Успешные `/f` и `/b` не доказывают, что Snapchat примет полученную attestation.

## Состав

- `app/src/main/java/xaif/i.java` — копия `xaif.i` из APK (+ аксессор `key()`);
- `app/src/main/java/xaif/MainActivity.java` — HTTP-сервер (ServerSocket, без зависимостей);
- `app/src/main/java/xaif/AttService.java` — START_STICKY-сервис (процесс живёт после «remove task»);
- `app/src/main/AndroidManifest.xml` — одна activity, INTERNET, debuggable;
- `app/src/main/jniLibs/*/libscplugin.so` — нативная библиотека из Snapchat APK;
- `build.ps1` / `setup-toolchain.ps1` — сборка без gradle/AGP.
