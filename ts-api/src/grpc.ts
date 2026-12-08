/**
 * gRPC-транспорт для Janus API поверх нативного fetch.
 *
 * Живой сервер (реверс `hkz.java:434`, probe9/10):
 *  - путь = **dot-формат** `/snapchat.janus.api.RegistrationService/<Method>`
 *    (slash-вариант из log-меток `vx20` сервером не маршрутизируется → grpc=12);
 *  - `content-type: application/grpc+proto`, `te: trailers`;
 *  - тело = `[0x00][4-byte BE len][protobuf message]`;
 *  - `grpc-status`/`grpc-message` — в HTTP-заголовках ответа;
 *  - 429 / grpc=8 (RESOURCE_EXHAUSTED, «LoadShedding») → ретрай с бэкоффом;
 *  - хосты gcp/aws эквивалентны (probe10); default — `gcp.api.snapchat.com:443`.
 *
 * Транспорт реализует интерфейс `Transport` из client.ts: получает логический
 * JSON (zod-схемы schema.ts), собирает protobuf через proto.ts и маппит ответ
 * `bfn0` обратно в логический `RegistrationResponse`.
 */
import crypto from 'node:crypto';
import type { Transport, TransportRequest } from './client.js';
import {
  REGISTRATION_ENDPOINTS,
  type EndpointName,
  type RegistrationResponse,
  type VerificationMethodResponse,
} from './schema.js';
import {
  buildAfng0,
  buildJiy,
  buildQlu,
  loadOrGenerateFideliusKeys,
  parseBfn0,
  type Bfn0,
} from './proto.js';

// ---------------------------------------------------------------------------
// Ошибки и опции
// ---------------------------------------------------------------------------

export class GrpcError extends Error {
  constructor(
    message: string,
    readonly grpcStatus: number,
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = 'GrpcError';
  }
}

export interface JanusTransportOptions {
  /** Хост Janus, default "gcp.api.snapchat.com" (aws.api.snapchat.com эквивалентен) */
  host?: string;
  /** Accept-Language, default "en-US" */
  locale?: string;
  /** Модель устройства для User-Agent, default "SM-S901B" */
  deviceModel?: string;
  /** BUILD_INCREMENT для UA (`Android <rel>#<inc>#<sdk>`), default 34 */
  buildIncrement?: number;
  /** BUILD_SDK для UA, default 34 */
  buildSdk?: number;
  /** Файл персиста Fidelius-ключей (`{spki, seed}` hex); без файла — новая пара на инстанс */
  keyFile?: string;
  /** Стабильный client_id (app персистит `iwd.b()`); default — новый UUID на инстанс */
  clientId?: string;
  /** ugn0.f19 cloudAccountId; default — новый на инстанс */
  cloudAccountId?: string;
  /** ugn0.f11 dsp mushroom device token; default — новый на инстанс */
  mushroomToken?: string;
  /** Имена в afn0.f1/f2 (в RegisterRequest их нет); default "Snap"/"Chatter" */
  firstName?: string;
  lastName?: string;
  /** afn0.f16 (`qt70.o0`), default 1 */
  appFlags?: number;
  /** afn0.f17 — SIM-state (`rnt0.ordinal()`), default 6 */
  simState?: number;
  /**
   * Значения att-oracle (probe14): `f12` — настоящий payload `xaif.i.f(g4y)`
   * с устройства (заменяет встроенный blob в ugn0.f12), `headers` — доп.
   * per-call заголовки (`x-snapchat-att`, `x-snapchat-att-sign`).
   */
  attestation?: { f12?: Buffer; headers?: Record<string, string> };
  /** Число ретраев 429/grpc=8, default 6 */
  maxRetries?: number;
  /** Базовая задержка ретрая, мс, default 500 (линейный бэкофф +400 мс/шаг) */
  retryDelayMs?: number;
}

interface GrpcResponse {
  http: number;
  grpcStatus: number;
  grpcMessage: string | null;
  payload: Buffer;
  retryAfterSec: number | null;
}

interface BuiltRequest {
  payload: Buffer;
  headers: Record<string, string>;
}

const DEFAULTS = {
  host: 'gcp.api.snapchat.com',
  locale: 'en-US',
  deviceModel: 'SM-S901B',
  buildIncrement: 34,
  buildSdk: 34,
  maxRetries: 6,
  retryDelayMs: 500,
} as const;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Транспорт
// ---------------------------------------------------------------------------

/**
 * Создать `Transport`, говорящий с живым Janus-сервером по-protobuf.
 *
 * Покрытые эндпоинты: `registerWithUsernamePassword` (полный `afn0`-рецепт),
 * `getPreferredVerificationMethod` (`jiy`; живой сервер отвечает пустым `kiy`).
 * Остальные бросают Error — proto-рецепты для них ещё не извлечены.
 */
export function createJanusTransport(opts: JanusTransportOptions = {}): Transport {
  const host = opts.host ?? DEFAULTS.host;
  const locale = opts.locale ?? DEFAULTS.locale;
  const deviceModel = opts.deviceModel ?? DEFAULTS.deviceModel;
  const buildIncrement = opts.buildIncrement ?? DEFAULTS.buildIncrement;
  const buildSdk = opts.buildSdk ?? DEFAULTS.buildSdk;
  const maxRetries = opts.maxRetries ?? DEFAULTS.maxRetries;
  const retryDelayMs = opts.retryDelayMs ?? DEFAULTS.retryDelayMs;

  const keys = loadOrGenerateFideliusKeys(opts.keyFile);
  const clientId = opts.clientId ?? crypto.randomUUID();
  const cloudAccountId = opts.cloudAccountId ?? `cloudacct-${crypto.randomUUID()}`;
  const mushroomToken = opts.mushroomToken ?? `mushroom-${crypto.randomUUID()}`;
  const firstName = opts.firstName ?? 'Snap';
  const lastName = opts.lastName ?? 'Chatter';

  // Per-call map приложения (hco0.f + lmw.o + j881; RESEARCH_REPORT.md §6.7).
  const baseHeaders: Record<string, string> = {
    'accept-encoding': 'br',
    'accept-language': locale,
    'allow-recycled-username': 'true',
  };

  const userAgent = (ctx: DeviceContextLike): string =>
    `Snapchat/${ctx.appVersion} (${deviceModel}; Android ${ctx.osVersion}#${buildIncrement}#${buildSdk}; gzip)`;

  const buildRequest = (endpoint: EndpointName, body: unknown, path: string): BuiltRequest => {
    const ctx = extractDeviceContext(body);
    const headers: Record<string, string> = {
      'user-agent': userAgent(ctx),
      'x-snap-janus-request-created-at': String(Date.now()),
    };

    if (endpoint === 'registerWithUsernamePassword') {
      const req = body as { username: string; password: string; birthday?: string };
      const payload = buildAfng0({
        firstName,
        lastName,
        username: req.username,
        password: req.password,
        birthday: parseBirthday(req.birthday),
        country: ctx.region ?? 'US',
        timezone: ctx.timezone ?? 'America/New_York',
        device: { clientId, qlu: buildQlu(keys), path, mushroomToken, cloudAccountId, f12: opts.attestation?.f12 },
        f16: opts.appFlags,
        simState: opts.simState,
      });
      if (opts.attestation?.headers) Object.assign(headers, opts.attestation.headers);
      return { payload, headers };
    }

    if (endpoint === 'getPreferredVerificationMethod') {
      const payload = buildJiy({ clientId, country: ctx.region ?? 'US', appVersion: ctx.appVersion });
      return { payload, headers };
    }

    throw new Error(
      `createJanusTransport: эндпоинт «${endpoint}» не реализован (proto-рецепт не извлечён)`,
    );
  };

  return async ({ endpoint, body }: TransportRequest): Promise<unknown> => {
    const spec = REGISTRATION_ENDPOINTS[endpoint];
    const built = buildRequest(endpoint, body, spec.path);
    const url = `https://${opts.host ?? spec.host}${spec.path}`;
    const resp = await grpcPost(url, built.payload, built.headers, baseHeaders, {
      maxRetries,
      retryDelayMs,
    });

    if (endpoint === 'registerWithUsernamePassword') {
      if (resp.grpcStatus === 8) {
        // RESOURCE_EXHAUSTED после всех ретраев — сервер троттлит
        return {
          status: 'throttled',
          retryAfterSec: resp.retryAfterSec ?? Math.ceil(((retryDelayMs * (maxRetries + 2)) / 1000)),
        } satisfies RegistrationResponse;
      }
      if (resp.grpcStatus !== 0) {
        throw new GrpcError(
          `registerWithUsernamePassword: grpc=${resp.grpcStatus} ${resp.grpcMessage ?? ''}`.trim(),
          resp.grpcStatus,
          resp.http,
        );
      }
      return mapBfn0(parseBfn0(resp.payload));
    }

    if (endpoint === 'getPreferredVerificationMethod') {
      if (resp.grpcStatus !== 0) {
        throw new GrpcError(
          `getPreferredVerificationMethod: grpc=${resp.grpcStatus} ${resp.grpcMessage ?? ''}`.trim(),
          resp.grpcStatus,
          resp.http,
        );
      }
      // Живой сервер отвечает пустым kiy (probe6 S7); we61-маппинг не извлечён.
      if (resp.payload.length === 0) return { method: 'none' } satisfies VerificationMethodResponse;
      return {
        method: 'none',
        reason: `kiy: ${resp.payload.length}B (маппинг we61 не извлечён)`,
      } satisfies VerificationMethodResponse;
    }

    throw new Error(
      `createJanusTransport: эндпоинт «${endpoint}» не реализован (proto-рецепт не извлечён)`,
    );
  };
}

// ---------------------------------------------------------------------------
// gRPC-фрейминг поверх fetch
// ---------------------------------------------------------------------------

async function grpcPost(
  url: string,
  payload: Buffer,
  headers: Record<string, string>,
  baseHeaders: Record<string, string>,
  retry: { maxRetries: number; retryDelayMs: number },
): Promise<GrpcResponse> {
  return attempt(0);

  async function attempt(n: number): Promise<GrpcResponse> {
    const frame = Buffer.alloc(5);
    frame.writeUInt8(0, 0);
    frame.writeUInt32BE(payload.length, 1);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/grpc+proto',
        te: 'trailers',
        ...baseHeaders,
        ...headers,
      },
      body: Buffer.concat([frame, payload]),
    });
    const grpcStatus = Number(res.headers.get('grpc-status') ?? '0');
    const grpcMessage = res.headers.get('grpc-message');
    const retryAfterRaw = res.headers.get('retry-after');
    const retryAfterSec = retryAfterRaw !== null && retryAfterRaw !== '' ? Number(retryAfterRaw) : null;
    const buf = Buffer.from(await res.arrayBuffer());
    const firstMessage = firstFrame(buf);

    if ((grpcStatus === 8 || res.status === 429) && n < retry.maxRetries) {
      await sleep(retry.retryDelayMs + n * 400);
      return attempt(n + 1);
    }
    return { http: res.status, grpcStatus, grpcMessage, payload: firstMessage, retryAfterSec };
  }
}

/** Первое length-prefixed сообщение из тела gRPC-ответа. */
function firstFrame(buf: Buffer): Buffer {
  let off = 0;
  while (off + 5 <= buf.length) {
    if (buf[off] !== 0) break;
    const len = buf.readUInt32BE(off + 1);
    return buf.subarray(off + 5, Math.min(off + 5 + len, buf.length));
  }
  return Buffer.alloc(0);
}

// ---------------------------------------------------------------------------
// Мапперы bfn0 → RegistrationResponse
// ---------------------------------------------------------------------------

function mapBfn0(b: Bfn0): RegistrationResponse {
  const now = Date.now();
  switch (b.status) {
    case 1:
      // Успех: oneof = c48 (login data). Snap-token выдаётся позже (шаг 5, auth service),
      // поэтому session заполняется минимально.
      return {
        status: 'registered',
        session: {
          snapToken: b.oneof ? b.oneof.bytes.toString('hex') : '',
          expiresAt: new Date(now + 86_400_000).toISOString(),
          scopes: ['basic'],
        },
      };
    case 2:
    case 4:
    case 5:
    case 7:
      // Challenge = device attestation (p561); ответ — AppRegisterAnswerChallenge.
      return {
        status: 'challenge_required',
        challenge: {
          token: b.oneof ? b.oneof.bytes.toString('hex') : `status-${b.status}`,
          type: 'attestation',
          difficulty: 50,
          issuedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 900_000).toISOString(),
        },
      };
    case 9:
      // COS-челлендж (j45(I) + ix2)
      return {
        status: 'challenge_required',
        challenge: {
          token: b.oneof ? b.oneof.bytes.toString('hex') : 'cos',
          type: 'custom',
          difficulty: 50,
          issuedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 900_000).toISOString(),
        },
      };
    default:
      // 3/10 — пустой ответ; 11..21 — отказ (18/19 username, 20/21 SS03-подобные).
      return { status: 'rejected', reason: b.text ?? `status ${b.status ?? '?'}` };
  }
}

// ---------------------------------------------------------------------------
// Хелперы тела
// ---------------------------------------------------------------------------

interface DeviceContextLike {
  appVersion: string;
  /** Android major version для UA, напр. "14" */
  osVersion: string;
  region?: string;
  timezone?: string;
}

function extractDeviceContext(body: unknown): DeviceContextLike {
  const b = body as { deviceContext?: DeviceContextLike };
  if (!b || !b.deviceContext) {
    throw new Error('createJanusTransport: в теле нет deviceContext (сначала setDeviceContext())');
  }
  return b.deviceContext;
}

function parseBirthday(iso?: string): { year: number; month: number; day: number } {
  if (!iso) return { year: 1991, month: 3, day: 8 };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return { year: 1991, month: 3, day: 8 };
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}