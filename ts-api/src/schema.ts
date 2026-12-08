/**
 * Zod-схемы и реестр эндпоинтов потока регистрации Snapchat.
 *
 * Источник: статический реверс `snapchat-14.33.1.0` (см. ../Snapchat_API.md,
 * ../registration_flow.html). Proto-схем в APK нет, поэтому тела запросов
 * описаны как «логические» типизированные JSON-структуры.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Контекст устройства (шаг 0 flow)
// ---------------------------------------------------------------------------

export const deviceContextSchema = z.object({
  /** Версия приложения, напр. "14.33.1.0" */
  appVersion: z.string(),
  /** Платформа: "android" | "ios" | ... */
  os: z.string(),
  /** Версия ОС устройства */
  osVersion: z.string(),
  /** Стабильный идентификатор устройства */
  deviceId: z.string(),
  /** Locale клиента, напр. "ru-RU" */
  locale: z.string(),
  /** Регион (страна), если определён */
  region: z.string().optional(),
  /** Тайм-зона, напр. "Europe/Moscow" */
  timezone: z.string().optional(),
});

export type DeviceContext = z.infer<typeof deviceContextSchema>;

// ---------------------------------------------------------------------------
// Выбор верификации (шаг 1)
// ---------------------------------------------------------------------------

export const verificationMethodSchema = z.enum([
  'email',
  'sms',
  'google',
  /** Сервер не запросил верификацию канала */
  'none',
]);

export type VerificationMethod = z.infer<typeof verificationMethodSchema>;

export const verificationMethodResponseSchema = z.object({
  method: verificationMethodSchema,
  /** Пояснение сервера, если есть */
  reason: z.string().optional(),
});

export type VerificationMethodResponse = z.infer<typeof verificationMethodResponseSchema>;

// ---------------------------------------------------------------------------
// Заявка на регистрацию (шаг 2) — три варианта
// ---------------------------------------------------------------------------

export const registerRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('username_password'),
    username: z.string().min(3),
    password: z.string().min(6),
    /** Дата рождения, ISO "YYYY-MM-DD" */
    birthday: z.string().optional(),
    email: z.string().email().optional(),
    phone: z.string().optional(),
  }),
  z.object({
    kind: z.literal('phone_email'),
    phone: z.string(),
    email: z.string().email().optional(),
  }),
  z.object({
    kind: z.literal('google'),
    /** Google ID Token из Sign-In */
    idToken: z.string(),
  }),
]);

export type RegisterRequest = z.infer<typeof registerRequestSchema>;

// ---------------------------------------------------------------------------
// Challenge (шаг 3)
// ---------------------------------------------------------------------------

export const challengeSchema = z.object({
  /** Токен челленджа: привязан к сессии, IP и времени */
  token: z.string(),
  type: z.enum(['captcha', 'attestation', 'proof_of_human', 'custom']),
  /** Сложность 0..100: динамическая, зависит от риск-скора */
  difficulty: z.number().min(0).max(100),
  /** ISO-8601 */
  issuedAt: z.string(),
  /** ISO-8601: после — токен недействителен */
  expiresAt: z.string(),
});

export type Challenge = z.infer<typeof challengeSchema>;

export const challengeAnswerSchema = z.object({
  /** Токен выданного челленджа */
  token: z.string(),
  /** Решение/proof (формат зависит от типа челленджа) */
  solution: z.string(),
  /** Device attestation, если сервер её ждёт */
  attestation: z.string().optional(),
});

export type ChallengeAnswer = z.infer<typeof challengeAnswerSchema>;

// ---------------------------------------------------------------------------
// Верификация канала (шаг 4)
// ---------------------------------------------------------------------------

export const verificationRequestSchema = z.object({
  channel: z.enum(['email', 'sms']),
  /** Email или телефон (может быть маскирован сервером) */
  destination: z.string(),
  /** TTL одноразового кода, сек (обычно ~5–15 мин) */
  ttlSec: z.number().int().positive(),
});

export type VerificationRequest = z.infer<typeof verificationRequestSchema>;

// ---------------------------------------------------------------------------
// Snap token + session (шаг 5)
// ---------------------------------------------------------------------------

export const sessionSchema = z.object({
  /** Внутренний snap-токен (`__xsc_local__snap_token`) */
  snapToken: z.string(),
  /** OAuth access token, если выдавался */
  accessToken: z.string().optional(),
  /** ISO-8601 */
  expiresAt: z.string(),
  /** Scopes токена, напр. "snap_token/api/api-gateway" */
  scopes: z.array(z.string()).default(['basic']),
});

export type Session = z.infer<typeof sessionSchema>;

// ---------------------------------------------------------------------------
// Ответы registration / challenge
// ---------------------------------------------------------------------------

export const registrationResponseSchema = z.discriminatedUnion('status', [
  /** Аккаунт создан сразу, без челленджа и верификации */
  z.object({
    status: z.literal('registered'),
    session: sessionSchema,
  }),
  /** Сервер требует решить челлендж */
  z.object({
    status: z.literal('challenge_required'),
    challenge: challengeSchema,
  }),
  /** Throttle по IP/устройству */
  z.object({
    status: z.literal('throttled'),
    retryAfterSec: z.number().int().positive(),
  }),
  /** Отказ (в т.ч. risk score) */
  z.object({
    status: z.literal('rejected'),
    reason: z.string(),
  }),
]);

export type RegistrationResponse = z.infer<typeof registrationResponseSchema>;

export const challengeAnswerResultSchema = z.discriminatedUnion('status', [
  /** Принято: сервер просит верифицировать канал */
  z.object({
    status: z.literal('accepted'),
    verification: verificationRequestSchema,
  }),
  /** Челлендж провален: повтор с большей сложностью или блокировка */
  z.object({
    status: z.literal('rejected'),
    reason: z.string(),
  }),
]);

export type ChallengeAnswerResult = z.infer<typeof challengeAnswerResultSchema>;

// ---------------------------------------------------------------------------
// Реестр эндпоинтов (из CSV/JSON реверса)
// ---------------------------------------------------------------------------

const JANUS = 'gcp.api.snapchat.com:443';
const AUTH = 'auth.snapchat.com';

function rpc(service: string, method: string, host: string) {
  return { kind: 'rpc' as const, service, method, host, path: `/${service}/${method}` };
}

function rest(host: string, path: string) {
  return { kind: 'rest' as const, host, path };
}

export const REGISTRATION_ENDPOINTS = {
  // --- Janus gRPC: snapchat.janus.api.* (основной путь) ---
  getPreferredVerificationMethod: rpc(
    'snapchat.janus.api.RegistrationService',
    'GetPreferredVerificationMethod',
    JANUS,
  ),
  registerWithUsernamePassword: rpc(
    'snapchat.janus.api.RegistrationService',
    'RegisterWithUsernamePassword',
    JANUS,
  ),
  registerWithPhoneEmail: rpc(
    'snapchat.janus.api.RegistrationService',
    'RegisterWithPhoneEmail',
    JANUS,
  ),
  registerWithGoogle: rpc('snapchat.janus.api.RegistrationService', 'RegisterWithGoogle', JANUS),
  answerChallenge: rpc(
    'snapchat.janus.api.RegistrationService',
    'AppRegisterAnswerChallenge',
    JANUS,
  ),
  verifyChallenge: rpc(
    'snapchat.janus.api.ChallengeOrchestrationService',
    'VerifyChallenge',
    JANUS,
  ),
  sendChannelVerificationCode: rpc(
    'snapchat.janus.api.LoginService',
    'SendChannelVerificationCode',
    JANUS,
  ),
  verifyChannel: rpc('snapchat.janus.api.LoginService', 'VerifyChannel', JANUS),

  // --- Snap token / session ---
  snapAccessToken: rest(AUTH, '/snap_token/pb/snap_access_tokens'),

  // --- Legacy REST (compat-слой) ---
  legacyRegister: rest(AUTH, '/loq/register_v2'),
  validateSession: rest(AUTH, '/scauth/validate'),
} as const;

export type EndpointName = keyof typeof REGISTRATION_ENDPOINTS;
export type EndpointSpec = (typeof REGISTRATION_ENDPOINTS)[EndpointName];
