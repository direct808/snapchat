# snapchat-registration-api

TypeScript-клиент потока **регистрации в Snapchat**, собранный по реверсу
APK `snapchat-14.33.1.0` (сервисы `snapchat.janus.api.*`).

Схемы и эндпоинты — из [`../Snapchat_API.md`](../Snapchat_API.md),
[`../snapchat_api.csv`](../snapchat_api.csv), визуализация flow —
[`../registration_flow.html`](../registration_flow.html).

> Proto-схем в APK нет, поэтому тела запросов/ответов — «логический»
> типизированный JSON (zod), а не protobuf-бинарь. Реальные имена полей
> могут отличаться на стороне сервера.

## Установка

```powershell
cd ts-api
npm install
```

## Flow (6 шагов)

| # | Шаг | Метод клиента | Эндпоинт (Janus) |
|---|-----|---------------|------------------|
| 0 | Device context | `setDeviceContext()` | — (локально) |
| 1 | Выбор верификации | `getPreferredVerificationMethod()` | `RegistrationService/GetPreferredVerificationMethod` |
| 2 | Заявка | `register()` | `RegistrationService/RegisterWith{UsernamePassword,PhoneEmail,Google}` |
| 3 | Challenge gate | `answerChallenge()` | `RegistrationService/AppRegisterAnswerChallenge` |
| 4 | Верификация канала | `sendVerificationCode()` / `verifyChannel()` | `LoginService/SendChannelVerificationCode`, `LoginService/VerifyChannel` |
| 5 | Snap token + session | `client.getSession()` | `auth.snapchat.com/snap_token/...` |

Ключевая идея: **шаг 2 возвращает не аккаунт, а требования сервера**
(`challenge_required` / `throttled` / `rejected`), поэтому клиент хранит
состояние flow (`client.flowState`) и кидает `FlowError`, если шаг
вызван не по порядку.

## Использование

```ts
import { SnapchatRegistrationClient, createFetchTransport } from 'snapchat-registration-api';

// Транспорт: ваш JSON-прокси поверх gRPC Janus (или тестовая заглушка)
const transport = createFetchTransport({ baseUrl: 'http://localhost:8080' });

const client = new SnapchatRegistrationClient(transport);

// Вариант А: оркестратор «в один вызов»
const session = await client.registerAndActivate({
  deviceContext: {
    appVersion: '14.33.1.0', os: 'android', osVersion: '14',
    deviceId: 'device-uuid', locale: 'ru-RU',
  },
  register: { kind: 'username_password', username: 'user1', password: 'pass123' },
  solveChallenge: (c) => Promise.resolve({ token: c.token, solution: '...' }),
  code: '482913', // код из письма/SMS
});

// Вариант Б: вручную по шагам
await client.setDeviceContext({ /* ... */ });
await client.getPreferredVerificationMethod();
const res = await client.register({ kind: 'phone_email', phone: '+79001234567' });
// res.status === 'challenge_required' → client.answerChallenge(...) → client.verifyChannel(code)
```

## Пример

```powershell
npm run example   # tsx example.ts — детерминированная заглушка сервера
npm run typecheck # tsc --noEmit
npm run build     # dist/ + .d.ts
```

## API

- **Схемы (zod):** `deviceContextSchema`, `registerRequestSchema`,
  `challengeSchema`, `verificationRequestSchema`, `sessionSchema`,
  `registrationResponseSchema`, `challengeAnswerResultSchema` + все типы.
- **Эндпоинты:** `REGISTRATION_ENDPOINTS` — реестр Janus gRPC-методов и
  legacy-путей (`/loq/register_v2`, `/scauth/validate`) с хостами
  `gcp.api.snapchat.com:443` / `auth.snapchat.com`.
- **Транспорт:** `Transport` (интерфейс), `createFetchTransport()`
  (готовая реализация на нативном fetch).
- **Клиент:** `SnapchatRegistrationClient` — состояние flow
  (`FlowState`), ошибки (`FlowError`), оркестратор `registerAndActivate()`.
