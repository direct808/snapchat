# Отчёт: реверс регистрации Snapchat (ts-api)

- **Дата:** 2026-12-06
- **APK:** `snapchat-14.33.1.0` (jadx-прогон `jdx/`, classes5.dex с `--show-bad-code` → `jdx5/`)
- **Эндпоинт:** `https://{gcp|aws}.api.snapchat.com/snapchat.janus.api.RegistrationService/RegisterWithUsernamePassword`
- **Транспорт:** gRPC/protobuf Janus поверх TLS (минимальный wire-кодек без `.proto`)

## 1. Цель

Реально зарегистрироваться в Snapchat через `ts-api` (`SnapchatRegistrationClient`)
против живого сервера: gRPC/protobuf Janus на `gcp.api.snapchat.com:443`
(и `aws.api.snapchat.com`), реверс APK `snapchat-14.33.1.0`.

## 2. Текущий статус (сводка)

| Этап | Статус |
|------|--------|
| Живой gRPC-эндпоинт, wire-формат, ретраи 429 | ✅ |
| User-Agent (формат `Snapchat/<ver> (<MODEL>; Android <rel>#<inc>#<sdk>; gzip)`) | ✅ принят |
| Fidelius-ключи (`qlu.f2 = fqu`, рецепт `fb4.apply` case 28) | ✅ приняты (ранее `InvalidFideliusClientKey`) |
| Форма запроса FULL (по `zx20.b()`) | ✅ парсится (ранее `InvalidAppParams`, grpc=3) |
| Валидация username (правила ≤15 симв., ≤1 разделитель) | ✅ пройдена (ранее status 18) |
| Per-call заголовки (probe6/7: H_APP + att + uuid + dsp + persisted keys) | ✅ не дают эффекта |
| Гео / хост / Argos-заголовки (probe8/10/11) | ✅ не дают эффекта |
| **Итоговый ответ сервера** | ⚠️ **status=20, «SS03 — suspicious activity»** |

Сервер отвечает на валидный запрос, но помечает клиента как подозрительный.
**Вывод после 11 проб:** SS03 устойчив ко всему клиентски-воспроизводимому;
остаются две невлияемые из Node гипотезы — device-bound native Argos и IP-репутация (§7).

## 3. Wire-формат

- `POST <endpoint>`, заголовки: `content-type: application/grpc+proto`, `te: trailers`,
  `user-agent: Snapchat/14.33.1.0 (SM-S901B; Android 14#34#34; gzip)`, `accept-language: en-US`
- Тело: `[0x00][4-byte BE length][protobuf message]`
- `grpc-status` / `grpc-message` — в HTTP-заголовках ответа
- 429 / `LoadShedding` → ретрай с бэкоффом
- Ответ: `bfn0` (protobuf)

**Путь = dot-формат:** `/snapchat.janus.api.RegistrationService/RegisterWithUsernamePassword`
(`hkz.java:434` — `unaryCall`). Slash-вариант `/snapchat.janus.api/RegistrationService/…`
(строки-метки логов в `vx20/xx20/yx20/kc20`, `klj0.b`-префиксы) на сервере **не маршрутизируется**
→ `grpc=12 UNIMPLEMENTED` (probe9 W0–W6, probe10 X3).

**Хост:** `ejk0` default для RegistrationService = `aws.api.snapchat.com` (30s), override из
`vgn0.c`; gcp и aws дают одинаковый SS03 (probe10) — хост не при чём.

## 4. Карты сообщений

### 4.1 `afn0` — запрос `RegisterWithUsernamePassword`

| # | Поле | Тип | Семантика (источник: `zx20.b()`/`p()`, `vx20.apply`) |
|---|------|-----|------------------------------------------------|
| f1 | b | string | firstName (`xhn0`) |
| f2 | c | string | lastName |
| f3 | t | string | username |
| f4 | I | string | password |
| f5 | X | k7m | birthday `{f1=year, f2=month, f3=day}` (int) |
| f6 | Y | string | country (upper) |
| f7 | Z | string | timeZone |
| f8 | m0 | enum | `cq2.K(x1i0.d)` (flavor) |
| f15 | n0 | ugn0 | device/attestation-блок (см. 4.2) |
| f16 | o0 | bool | `qt70.o0` (persisted) |
| f17 | p0 | repeated int (**unpacked**, `p9eVar.K(17,v)` per element) | SIM-state: `vx20.apply` → `mx20.a[rnt0.ordinal()]`; `rnt0` — SIM-state enum, `GENERAL_UNKNOWN→0`, `CARD_RESTRICTED→10`, probe шлёт `6` |
| f18 | q0 | q4f | `{f1=bool}` — `fpnv` |

### 4.2 `ugn0` — блок устройства

| # | Тип | Семантика |
|---|-----|-----------|
| f1 | string | client_id (`iwd.b()`) — **persisted в app, уникален на устройство** |
| f2 | string | `qt70.r` |
| f3 | string | instance uuid (`j641.a()`, per-request) |
| f4 | string | `qt70.d` |
| f5, f6 | string | не ставятся в register-flow |
| f7 | zae | `{f1=str→"", f2=str2→"", f3=389, f4=attBytes}` |
| f8 | string | `ip51.e()` (string id) |
| f9 | dgh0 | `{cof: packed int[]}` |
| f10 | qlu | fidelius: `{f2=fqu}` |
| f11 | dsp | `{f1=str}` — **mushroom device token** (`y25.g` → `a4d0 MushroomDeviceTokenManager`, persisted) |
| f12 | bytes | `dap0.d(flow, oj4.a)` — **подписанная attestation** (`g4y`-подобный blob; native sign) |
| f13, f14, f17, f18 | str/bytes/int/str | не ставятся |
| f15 | int | flow id: **1**=username/password, 2=phone/email, 3=google (`i2`) |
| f16 | repeated bytes (**unpacked**) | сериализованные `k561` (VendorAttestation) из `o561`-list |
| f19 | string | cloudAccountId |

### 4.3 `fqu` ( Fidelius )

Рецепт из `fb4.apply` case 28 (`ugn0.f10`):

- `fqu.f1` = `pubKeyDER[26..91]` — raw point P-256 (`0x04||X||Y`, 65 байт)
- `fqu.f2` = HMAC-SHA256(key = iwek 32B seed, msg = pubKeyDER)
- `fqu.f3` = iwek (seed, 32B)
- `fqu.f4` = version (10 по умолчанию; 9 если tweak `slu.s0`)
- `qlu.f1` = device key list (пусто), `qlu.f3` = AndroidID bytes (опц.)

Ключи персистятся в `reg-keys.json`; новизна ключа на SS03 не влияет (probe7 T1 vs T2).

### 4.4 `bfn0` — ответ

| # | Поле | Тип |
|---|------|-----|
| f1 | t | int — статус |
| oneof `a` | b | w=18→`c48`(2), w=26→`uk2`(3), w=34→`zud`(4), w=42→`ywd`(5), w=50→`ix2`(6), w=82→`fks`(10), w=90→`I` bytes(9) |

**Статусы `bfn0.t`** (обработка: `zx20.c`, строки 332–422; case 20 ∈ группа 11..21 →
`y35(j, status, fks.b, null, c45(5), 8)` — терминальная ошибка, без ретрая/смены флоу):

| Статус | Значение |
|--------|----------|
| 1 | успех (`c48`, логин `LOGIN_API_SUCCEED`) |
| 2 / 4 / 5 / 7 | challenge — **device attestation** (`p561`: `GOOGLE_SAFETY_NET`, `GOOGLE_PLAY_INTEGRITY_CLASSIC/STANDARD`, `HUAWEI_SYS_INTEGRITY`, `GOOGLE_ANDROID_KEY_ATTESTATION`) |
| 3 / 10 / default | пустой ответ (`i35`) |
| 9 | COS (`j45(I)` + `ix2`) |
| 11–21 | отказ; текст в `fks.f1`. Подтипы: 16→1, 17→3, 18/19→2 (username), 20/21→5 |

Известные тексты отказа:
- **18** — ошибки username («Usernames can only include one `-`, `_`, or `.`…», «…longer than 15 characters»)
- **20** — **SS03**: «Due to repeated attempts or other suspicious activity, your access to Snapchat is temporarily disabled. Support code: SS03»

Ответ SS03 на wire = только `{f1: varint 20, f10: fks{f1: string}}` (полный дамп probe8).

## 5. Матрица проб

### 5.1 `reg-probe.mjs` (A–G) — кумулятивные варианты

Все: `grpc=3 InvalidAppParams`. Ранние итерации: `qlu{}` → `InvalidFideliusClientKey`;
`qlu{fqu}` v9/v10 ±androidId ±deviceKey → `InvalidAppParams`.

### 5.2 `reg-probe2.mjs` (H–R) — FULL по `zx20.b()` + бисекция

| Вариант | Изменение | Результат |
|---------|-----------|-----------|
| H FULL | всё | grpc=0, **status=20 SS03** |
| I FULL-cof | +dgh0.cof | status=20 |
| J | −f16 (o561) | status=20 |
| K | −f12 (signed attestation) | **InvalidAppParams** |
| L | −f7 (zae) | status=20 |
| M | −f17 (sim) | status=20 |
| N | −f15 (flowId) | status=20 |
| O | −f19 (cloudAcct) | status=20 |
| P | −ids (f1,f2,f4,f8) | **InvalidAppParams** |
| Q | −f9 (dgh0) | status=20 |
| R | −f16 (bool) | status=20 |

**Вывод:** обязательны `ugn0.f12` (подписанная attestation) и строковые id
`f1/f2/f4/f8`. Остальные поля можно опускать — сервер их принимает.

### 5.3 `reg-probe3.mjs` — полный дамп payload FULL-варианта

`f1=20`, `f10=fks{f1="…SS03"}` — подтверждён текст.

### 5.4 `reg-probe4.mjs` (V1–V4) — human-like данные + заголовки

| Вариант | Данные | Результат |
|---------|--------|-----------|
| V1 | «j.smith.wonder» | status=18 (два разделителя в username) |
| V2 | +x-snapchat-uuid, +x-snap-device-id | status=18 |
| V3/V4 | после пауз 20s/45s | status=18 |

**Вывод:** сервер валидирует username *до* проверки «suspicious activity»;
паузы/ретраи SS03 не снимают.

### 5.5 `reg-probe5.mjs` — валидные username

| Username | Результат |
|----------|-----------|
| `jsmithw61989` (12 симв.) | status=20 SS03 |
| `j.smithw61989` | status=20 SS03 |
| `j_smithw61989` | status=20 SS03 |

**Вывод:** при валидном username все запросы стабильно упираются в SS03.

### 5.6 `reg-probe6.mjs` (S0–S7) — att-заголовки, extras, GetPreferredVerificationMethod

| Вариант | Изменение | Результат |
|---------|-----------|-----------|
| S0 baseline | валидный username, без доп. заголовков | status=20 |
| S1 | +x-snapchat-uuid +x-snap-device-id | status=20 |
| S2 | +x-snapchat-att = b64(g4y) (без подписи) | status=20 |
| S3 | +x-snapchat-att = b64(HMAC-SHA256(key64, g4y)) | status=20 |
| S4 | +x-snapchat-att = b64(HMAC-SHA512(key64, g4y)) | status=20 |
| S5 | стабильный clientId + S3-заголовки | status=20 |
| S6 | + ugn0 extras (f11=dsp, f13, f14, f17, f18) + S1 | status=20 |
| S7 | **GetPreferredVerificationMethod** (dot path) | **grpc=0, пустой payload** |

**Вывод:** клиентский уровень не заблокирован наглухо — соседний метод того же
сервиса отвечает grpc=0. SS03 специфичен для register-данных/контекста.

### 5.7 `reg-probe7.mjs` (T1–T4) — app-точные заголовки + persisted keys

Per-call header map (реконструкция: `zx20.j` → `lmw.o` → `j881` default; см. §6.7):
`Accept-Encoding: br`, `Accept-Language`, `X-Snap-Janus-Request-Created-At`,
`allow-recycled-username: true`. Fidelius-ключ + clientId персистятся (`reg-keys.json`).

| Вариант | Изменение | Результат |
|---------|-----------|-----------|
| T1 | H_APP, fresh keys, random f12 | status=20 |
| T2 | H_APP, persisted keys + stable clientId | status=20 |
| T3 | T2 + f12=g4y blob + f11=dsp (mushroom token) | status=20 |
| T4 | T2 + f12=g4y blob, без dsp | status=20 |

**Вывод:** новизна ключа и реалистичность f12/dsp на SS03 не влияют.

### 5.8 `reg-probe8.mjs` (V1–V4) — гео-матчинг + полный дамп

ipinfo: `130.49.219.240` → Vienna, AT, Europe/Vienna, AS215540 GLOBAL CONNECTIVITY (DC/VPN IP).

| Вариант | Данные | Результат |
|---------|--------|-----------|
| V1 control | US / en-US / America/New_York | status=20 |
| V2 geo-match | AT / en-GB / Europe/Vienna | status=20 |
| V3 geo+emptyCA | AT / en-GB / Europe/Vienna, без f19 | status=20 |
| V4 geo+de | AT / de-AT / Europe/Vienna | status=20 |

Полный дамп payload (V2): только `f1=20` + `f10=fks{text}`.

### 5.9 `reg-probe9.mjs` (W0–W6) — slash-путь + варианты native-подписи

| Вариант | Изменение | Результат |
|---------|-----------|-----------|
| W0 | slash path `/snapchat.janus.api/RegistrationService/…`, без att | **grpc=12** |
| W1–W6 | slash + att-подписи (HMAC-256/512, SHA-256/512 concat, min-g4y, half-key) | **grpc=12** все |

**Вывод:** slash-путь (log-label из `vx20:75`) сервером не маршрутизируется —
рабочий путь только dot-формат (подтверждено `hkz:434 unaryCall`).

### 5.10 `reg-probe10.mjs` (X0–X3) — хост aws vs gcp

| Вариант | Изменение | Результат |
|---------|-----------|-----------|
| X0 | aws.api.snapchat.com, dot path | status=20 |
| X1 | aws + x-snapchat-att (HMAC) | status=20 |
| X2 | gcp control | status=20 |
| X3 | aws + slash path | grpc=12 |

**Вывод:** оба хоста дают одинаковый SS03; маршрутизация от пути не зависит.

### 5.11 `reg-probe11.mjs` (Y0–Y5) — эмуляция native Argos-заголовков

Цепочка (реверс §6.5): `kud("__attestation")` → `dap0.a` → `c1z` case 18 → нет правил
→ type=5 → `ArgosClient.getArgosTokenAsync(path)` (native djinni/libclient.so) →
`b34` case 14 → map заголовков (`x-snapchat-att` / `-att-sign` / `-att-token`)
+ опц. `x-snapchat-argos-strict-enforcement: true`.

| Вариант | Изменение | Результат |
|---------|-----------|-----------|
| Y0 control | без argos-заголовков | status=20 |
| Y1 | +x-snapchat-att-token + x-snapchat-att-sign (dummy b64) | status=20 |
| Y2 | Y1 + strict-enforcement | status=20 |
| Y3 | Y1 + x-snapchat-uuid + x-snap-device-id | status=20 |
| Y4 | Y1 + f16=0 | status=20 |
| Y5 | Y1 + x-snapchat-att = b64(HMAC-SHA256(key64, g4y)) | status=20 |

**Вывод:** presence/verification dummy-заголовков Argos SS03 не снимает.
Реальные значения device-bound (native) — из Node не воспроизвести.

### 5.12 `reg-probe12.mjs` / `reg-probe12b.mjs` (G0–G5) — прямой вызов ArgosService/GetTokens

 Native-строка `/snap.security.ArgosService/GetTokens` (libclient.so @ 0x10b51d) —
сервис есть в каталоге janus (`snapchat_api.json`, hosts пустые). Проверяем reachable ли.

| Проба | Host | Request body | Результат |
|-------|------|--------------|-----------|
| G0 | gcp | empty message | http=200, grpc=0, payload 0B |
| G1 | aws | empty message | http=**401** |
| G2 | gcp | empty + H_APP | 200 / grpc=0 / 0B |
| G3 | gcp | `{f1: registerPath}` | 200 / grpc=0 / 0B |
| G4 | gcp | `{f1: varint 5}` | 200 / grpc=0 / 0B |
| G5 | gcp | `{f1: bytes32}` | 200 / grpc=0 / 0B |
| 12b | gcp | `{f1: 5}` + H_APP | 200, `content-length: 0`, envoy-декоратор подтверждает маршрут |

**Вывод:** GetTokens reachable на gcp (aws → 401), принимает любой/пустой request,
но **ничего не выдаёт** (даже gRPC-фрейма нет). Native-клиент получает токены через
session channel с `AuthContext.mHeaders` (§9.5) и/или при ротации (cold-token).

### 5.13 `reg-probe13.mjs` (Z0–Z9) — att-payload в форме ij3 (g4y{f1,f2,f3})

Гипотеза: probe9/11 считали `xaif.i.f` как HMAC(key64, g4y{f2,f3,f4,f5}) — не та
форма. `ij3` строит **g4y{f1,f2,f3}**; пробуем identity/HMAC256/SHA-256 по нему.

| Проба | f1 | f2 (path) | f(i) | Дополнительно | Результат |
|-------|----|-----------|------|---------------|-----------|
| Z0 | — | — | — | control | SS03 |
| Z1 | "" | RPC path | identity | — | SS03 |
| Z2 | "" | RPC path | HMAC256(key64) | — | SS03 |
| Z3 | "" | RPC path | SHA-256(key64‖·) | — | SS03 |
| Z4 | username | RPC path | HMAC256(key64) | — | SS03 |
| Z5 | username | RPC path | HMAC256(key64) | +sign | SS03 |
| Z6 | username | RPC path | HMAC256(key64) | +sign +att-token +strict | SS03 |
| Z7 | username | RPC path | HMAC256(key64) | +sign +token +strict +uuid | SS03 |
| Z8 | "" | RPC path | HMAC256(key64) | type=2 | SS03 |
| Z9 | "" | `__attestation` | HMAC256(key64) | — | SS03 |

**Вывод:** форма ij3 не помогла — обе формы g4y ({f2..f5} и {f1,f2,f3}) и все
кандидаты на `xaif.i.f` дают SS03. Реальная `f` — не наивный HMAC/SHA и/или
payload содержит device-bound вход. H6 закрывается только устройством (дамп/FFI).

## 6. Ключевые находки (сводка)

1. **Правила username:** ≤15 символов; максимум один разделитель из `-`, `_`, `.`.
2. **Status 18** = `USERNAME_*` ошибки, текст в `fks.f1`; **status 20** = SS03.
3. **Challenge 2/4/5/7** — не SMS, а device-attestation (`p561`);
   ответ — `RegistrationService/AppRegisterAnswerChallenge` (`l43{p43,n43,hx2,bytes,dsp}` → `m43`), вызов в `qmv.java:1200`.
4. **SMS-код** — отдельный flow в `LoginService` (`utm.java:783,812`):
   `SendChannelVerificationCode` (`hcr0`→`icr0`) + `VerifyChannel` (`wf61{b,c,t=qlu,I=zae,X=hm70}`→`xf61`);
   в ts-api уже смоделировано как шаг 4 (`sendVerificationCode()`/`verifyChannel()`).
5. **Argos-пайплайн (async-ветка `kud`):** dot-путь не матчит slash-префиксы `klj0.b/c`
   (`xq01.l0` = startsWith) → `i=0` → `z7q.i(dap0.a(path,"no_id"))` → `c1z` case 18:
   правил в `argosConfig.b` нет (default `m3f.X` = empty) → type=5 ∈ {5,6} →
   `ArgosClient.getArgosTokenAsync(path)` (native djinni → libclient.so) →
   `b34` case 14 → map заголовков + опц. `x-snapchat-argos-strict-enforcement: true`.
   Пустой map = `e9s.a` (read-only empty).
6. **Native-строки libclient.so:** `x-snapchat-att`, `x-snapchat-att-sign`,
   `x-snapchat-att-token`, `x-snapchat-uuid`, `x-snapchat-probe`, `argos_token` →
   реальное register-событие несёт native Argos-заголовки (device-bound).
7. **Per-call grpc header map** (register): `hco0.f("Accept-Encoding","br")` +
   `Accept-Language` + `X-Snap-Janus-Request-Created-At` + (`X-Snap-Route-Tag` если tweak
   `g25.JANUS_ROUTE_TAG` не пуст; `X-Snap-Pre-Auth-Access-Token` если есть) +
   `allow-recycled-username: true` (`lmw.o`; `jms-*` — только response-логи).
   Transport-level (UA, UUID и пр.) добавляет native `UnifiedGrpcService` (`k441.a`).
   `BuildConfig.APPLIVERY_SECRET` = `""` — red herring (дефолты tweaks/`yen0.t` пустые).
8. **Sync-рецепт `x-snapchat-att`** (для slash/loq-путей):
   `base64(xaif.i.f(toByteArray(g4y)), NO_WRAP|NO_PADDING)`,
   `g4y{f2=path, f3=2, f4=kj3, f5=empty}`; `xaif.i.f` — native `libscplugin.so`
   (обфусцирован, алгоритм не извлечён); статический `key64` (64B) выписан из `xaif.i.i`.
9. **`GetPreferredVerificationMethod`** (dot path) → grpc=0, пустой payload —
   клиент не заблокирован на уровне сервиса.
10. **Argos размазан по двум .so:** `libclient.so` (44.1MB, stripped) = ArgosClient +
    token manager + gRPC-session machinery; `libscplugin.so` (2.4MB) = JNI-мост `xaif.i`
    (attestation-примитивы `f`/`b`, RegisterNatives, obfuscated JNI_OnLoad, SHA-256
    H-init, версия «14.33»). JNI-стабы libclient.so тонкие (vtable-диспатч).
11. **GetTokens proto восстановлен:** request = **empty message**; response = два slot'а
    токенов — type ∈ **{2,4,5}** (ARGOS-семейство, mask `0x34`) и type ∈ **{1,6}**
    (LEGACY); presence-mask `[resp+0x10]` bit0/bit1; хранение в manager через `0x1405f54`.
    Refresh-триггеры — строки-правила `get_token` / `preemptive_refresh`.
12. **Attestation payload (async-ветка):** `ij3.getAttestationPayloadProto(str, str2, i)`
    строит **g4y{f1=str, f2=path, f3=type}** (другая форма, чем c1z-правила!) →
    `xaif.i.f(bytes)` → payload; подпись — `xaif.i.b(payload, key)`. Probe9 брал HMAC(key64,
    g4y{f2,f3,f4,f5}) — **не та форма**; probe13-кандидат: g4y{f1,f2,f3}.
13. **AuthContext.mHeaders** (`ArrayList<Header>` из auth-token pair + доп. map) навешиваются
    native-каналом на все вызовы сессии, **включая GetTokens** — у нас не воспроизведены;
    `TokenErrorCode {NETWORKFAILURE, OTHERTOKENERRORS}`; `ArgosType {NONE, LEGACYARGOS,
    ARGOS, BOTH}` — 2-bit классификатор заголовков `x-snapchat-att`/`-att-token` (+
    `argoslatency`, `feature`) в native @ 0xc91380.

## 7. Гипотезы SS03 — статус

| # | Гипотеза | Статус |
|---|----------|--------|
| H1 | заголовки (att/uuid/device-id) | ❌ проверена probe6 S1–S4, probe11 — не влияет |
| H2 | **IP-репутация** (Vienna DC/VPN, AS215540) | ⚠️ **осталась** — гео-матчинг SS03 не снял (probe8), сменить IP из Node нельзя |
| H3 | недостающие поля ugn0/afn0 | ❌ probe6 S6 — extras не влияют; обязательные найдены (probe2) |
| H4 | client_id «много новых устройств» | ❌ probe7 T2 — persisted stable clientId не влияет |
| H5 | UA / accept-language / locale | ❌ probe7/8 — не влияет |
| H6 | **native Argos-заголовки** (device-bound `x-snapchat-att*`) | ❌ **не закрыта из Node** — структура GetTokens восстановлена (§9.4); probe13 (Z0–Z9, §5.13): обе формы g4y + identity/HMAC/SHA → SS03. Значения считает только device (`xaif.i.f/b`) |
| H7 | хост / путь / метод | ❌ probe9/10 — dot-путь + gcp/aws эквивалентны |

**Conclude:** SS03 — серверное решение по (device-bound Argos, IP-репутации, истории
с этой подсети). Клиентский рецепт вычерпан: 13 проб, все воспроизводимые факторы
перебраны (probe13 — обе формы g4y и три кандидата на `xaif.i.f` — SS03);
native-реверс (§9) показал, где именно живёт attestation (libscplugin.so)
и почему голой gRPC-вызов GetTokens пуст. Для проверки H2/H6 нужны: запуск с
мобильного/резидентного IP, дамп живого запроса с устройства, либо arm64-FFI/QEMU
(lib'ы только arm64-v8a/armeabi-v7a — x64-Node их не загрузит).

## 8. План проб (SS03) — выполнен

1. ~~Диагностика `GetPreferredVerificationMethod`~~ → grpc=0 (probe6 S7).
2. ~~H1: uuid/device-id/att~~ → probe6/9/10/11.
3. ~~H4: persisted clientId~~ → probe7.
4. ~~H3: extras~~ → probe6 S6.
5. ~~H5: locale/TZ~~ → probe8.
6. ~~Argos dummy~~ → probe11.

Оставшиеся невлияемые из Node: H2 (IP), H6 (native Argos).

## 9. Native RE: libclient.so + libscplugin.so (Argos)

Метод: `llvm-objdump` (aarch64) + Python-сканер ADRP+ADD xrefs по `.rodata`
(`libclient-xref.py`); `.rodata` libclient.so: vaddr == file offset;
`.text`: vaddr = off + 0x4000.

### 9.1. Архитектура: два .so

| .so | Размер | Роль |
|-----|--------|------|
| `libclient.so` | 44.1 MB, stripped (`.dynsym` 2159) | ArgosClient, token manager, gRPC-session machinery |
| `libscplugin.so` | 2.4 MB | JNI-мост `xaif.i`: attestation-примитивы `f`/`b`/`a..h` + key64 |

`xaif.i` (Java: 8 native-методов + static `key64` 64B) регистрируется через
RegisterNatives в `JNI_OnLoad` libscplugin.so (@ 0x12ab30, 1912B — CF-flattening +
XOR-дешифровка строк; `Java_xaif_*` в dynsym нет). В libscplugin.so: SHA-256
H-init @ 0x81810, версия «14.33». **ABI: только arm64-v8a + armeabi-v7a** →
прямой FFI из x64-Node невозможен (нужен arm64 device/QEMU).

### 9.2. JNI-поверхность (libclient.so)

- `Java_…ArgosClient_createInstance` @ 0xdd6e40 (6124B) — djinni:
  `createInstance(PlatformClientAttestation, Configuration, AuthContextDelegate,
  ArgosPlatformBlizzardLogger, DispatchQueue)`.
- `native_1getArgosTokenAsync` @ 0xe02ab0 (552B) — **тонкий мост**: JNI-конверсия
  (path, str2, callback) → vtable[**0xf8**] C++-объекта.
- `native_1getAttestationHeaders` @ 0x1403b4c (416B) —
  `getAttestationHeaders(str, str2, bool, str3, ArgosMode) → ArrayList<Header>`.

### 9.3. Attestation payload pipeline (Java → libscplugin)

`ij3.getAttestationPayloadProto(str, str2, i)`:
1. Строит **g4y{f1=b(str), f2=c(str2=path), f3=t(i)}** — форма, отличная от
   c1z-правил ({f2,f3,f4,f5});
2. `MessageNano.toByteArray(g4y)` → `xaif.i.f(bytes)` (native) → payload;
3. `ij3.getSignature(payload, key)` → `xaif.i.b(bytes, str)` (native) → подпись.

Итоговые заголовки: `x-snapchat-att` = b64(`f(g4y)`) (находка 8),
`x-snapchat-att-sign` = b64(`getSignature(...)`), `x-snapchat-att-token` = серверный
токен из GetTokens. Probe9/11 проверяли HMAC(key64, g4y{f2,f3,f4,f5}) — **не та форма**;
кандидат probe13 — g4y{f1,f2,f3} из ij3.

### 9.4. Token manager (libclient.so, зона 0x140422c–0x1407d00)

- **GetTokens send:** `0x140422c` / `0x1404388` — generic `makeUnaryCall(channel, ctx,
  path, flags, sink)`; ctx — из **пустой строки** (0x466f58) + path; service name
  «ArgosService» (0x173e3b); path «/snap.security.ArgosService/GetTokens» (0x10b51d);
  **request = empty message**.
- **Response processor `0x140727c`:** presence mask `[resp+0x10]` (bit0/bit1);
  token A `[resp+0x30]`, token B `[resp+0x38]`; type = `[token+0x20]`:
  - A: `(1<<type) & 0x34 ≠ 0` → type ∈ **{2, 4, 5}** → slot1 (ARGOS-семейство);
  - B: type ∈ **{1, 6}** → slot2 (LEGACY-семейство);
  - запись в manager state через `0x1405f54`.
- **Refresh-триггеры:** сравнение строк `get_token` (0xffc88) / `preemptive_refresh`
  (0x10b50a) — аналог m3f-правил.
- **Ошибки/логи:** «Failed to serialize message» (0xf3f60), «Failed to deserialize
  response» (0x19833a), log-tag «ClientAttestation.ArgosServiceClient» (0x21e7cc).
- **Header assembly (fn @ 0xe06740):** map из `x-snapchat-att-token` (0x98f39) +
  `argos_token` (0x188095); проверка `ArgosMode` (enum 1..2 = LEGACYONLY/BLOCKING*).
- **Header classifier (зона 0xc91380):** читает `argoslatency` (0x1a4df0),
  `x-snapchat-att` (0x1a4dfd), `x-snapchat-att-token`, `feature` (0x132302) из header
  map → 2-bit enum → **ArgosType {NONE, LEGACYARGOS, ARGOS, BOTH}** → `[obj+0x7c]`.

### 9.5. Auth context

- `AuthContextDelegate.getAuthContext(req, cb)` → `asv0` → PublishSubject →
  `i4n0(23)` → dap0-пайплайн (из Java-RE) → native `AuthContextCallback_00024CppProxy`.
- `AuthContext` (grpc pkg): `mHeaders: ArrayList<Header>` (auth-token header +
  доп. map из pair'ов `kch0(name,value)`, prr0 case 4) + `TokenErrorCode
  {NETWORKFAILURE, OTHERTOKENERRORS}` + latency-метрики. **mHeaders навешиваются на
  session channel — в т.ч. на GetTokens** (у probe12 их нет → пустой ответ).

### 9.6. Вердикт

- Структура GetTokens восстановлена полностью (request/response/slot'ы/типы).
- Payload+signature считает **libscplugin.so** (`xaif.i.f`/`i.b`) — обфусцирован,
  наивный HMAC(key64, ·) не подошёл (probe9/11 — другая форма g4y).
- Воспроизводимость в Node: (a) FFI — только arm64 (device/QEMU/Android VM);
  (b) дамп живого запроса с устройства (frida/okhttp log); (c) ~~probe13~~ —
  **выполнено (§5.13)**: g4y{f1,f2,f3} × identity/HMAC/SHA × stack-варианты —
  все SS03, наивный `xaif.i.f` не угадан.
- SS03 по-прежнему device-bound: H2 (IP) + H6 (native att) не закрыты из Node.

### 9.7. Итоговый вердикт (просто)

1. **Рецепт регистрации известен на 100%** — протокол, dot-путь, body, транспорт,
   ретраи. Всё, что можно было выучить без native-кода, выучено.
2. **Дефицит — только в значениях** заголовков `x-snapchat-att` / `-att-sign`: их
   считает обфусцированный arm64-код `xaif.i.f` / `i.b` в `libscplugin.so` из
   `g4y{f1,f2,f3}`. TypeScript из закрытого бинарника значение не возьмёт.
3. **Почему голый GetTokens вернул `content-length: 0`:** native навешивает
   `AuthContext.mHeaders` (auth-токен + доп. пары) на канал сессии — без них
   сервер токены не выдаёт.
4. SS03 останется, пока эти значения не воспроизведены **или** IP не сменится
   на резидентный (H2).

Три пути воспроизведения (от дешёвого к дорогому):

| Путь | Суть | Цена / шанс |
|------|------|-------------|
| **probe13** | форма `ij3`: `g4y{f1,f2,f3}` + b64/HMAC-варианты | ✅ выполнено — **SS03 во всех 10** вариантах (§5.13) |
| **Дамп с устройства** | живой `RegisterWithUsernamePassword` на Android (frida/okhttp) | надёжно / нужно устройство |
| **arm64-FFI/QEMU** | запустить `libscplugin.so` на ARM-машине и дёрнуть `i.f`/`i.b` | воспроизводимо / сложно |

## 10. Артефакты

- **Пробы:** `C:\Users\direct808\AppData\Local\Temp\opencode\reg-probe{,2,3,4,5,6,7,8,9,10,11,12,12b,13}.mjs`
- **Персист-ключи:** `…\opencode\reg-keys.json` (Fidelius spki+seed)
- **Декомпиляция:** `…\opencode\jdx\` (полный прогон), `…\opencode\jdx5\` (classes5,
  читаемые `zx20.b/p/c`, `vx20`), `…\opencode\c1z-out\` (перекомпилированный `c1z`),
  `…\opencode\bc-out\` (`com.snap.buildconfig.BuildConfig`)
- **Ключевые классы:** `zx20` (билдер/оркестрация/статусы), `vx20` (SIM→f17, dot-path log),
  `hkz` (unaryCall dot-path, case 11/12/13), `ejk0` (host RegistrationService),
  `bfn0`/`afn0`/`ugn0`/`fqu`/`qlu`/`k561`/`o561`/`dap0`/`kud`/`klj0`/`xq01` (wire/att-ветки),
  `c1z`/`z7q`/`b34`/`kj3`/`m3f`/`e9s`/`ArgosClient` (Argos-пайплайн),
  `hco0`/`lmw`/`oy4`/`u5i0`/`j881`/`g25`/`k441`/`bit` (заголовки/транспорт),
  `mx20`/`rnt0` (SIM), `p561` (challenge-тип), `qmv`/`l43`/`m43` (AppRegisterAnswerChallenge),
  `utm`/`hcr0`/`wf61`/`icr0`/`xf61` (SMS), `jiy`/`kiy` (GetPreferredVerificationMethod),
  `fr70`/`uhn0`/`whn0`/`yx20`/`yen0` (phone/email flow)
- **Native:** `…\opencode\apk\lib\arm64-v8a\libclient.so` (Argos, `x-snapchat-att*`),
  `libscplugin.so` (signer `xaif.i.f`); дизасм-дампы `…\opencode\libclient-*.txt`,
  `scplugin-jnionload.txt`, xref-сканер `…\opencode\libclient-xref.py`;
  классы `ij3`/`jj3`/`gap0` (attestation payload), `xaif.i` (JNI + key64),
  `asv0`/`kch0`/`prr0`/`a5v0` (auth context)
- **Проект:** `D:\direct\snapchat\ts-api\` (`src/client.ts`, `schema.ts`, `example.ts`,
  `src/grpc.ts`) — правки под gRPC-транспорт выполняются после подтверждения плана.