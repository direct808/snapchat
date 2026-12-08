/**
 * SnapchatRegistrationClient — типизированный клиент потока регистрации.
 *
 * Flow (см. registration_flow.html):
 *   0. device context  -> setDeviceContext()
 *   1. выбор верификации -> getPreferredVerificationMethod()
 *   2. заявка -> register()
 *   3. challenge gate -> answerChallenge()
 *   4. верификация канала -> sendVerificationCode() / verifyChannel()
 *   5. snap token + session -> сессия в client.getSession()
 *
 * Транспорт инъецируется: реальный сервер — gRPC/protobuf (Cronet), а мы
 * говорим на «логическом» JSON, поэтому транспорт подставляет вызывающий код
 * (fetch-прокси, grpc-web, тестовая заглушка и т.п.).
 */
import {
  REGISTRATION_ENDPOINTS,
  challengeAnswerSchema,
  challengeAnswerResultSchema,
  deviceContextSchema,
  registerRequestSchema,
  registrationResponseSchema,
  sessionSchema,
  verificationMethodResponseSchema,
  verificationRequestSchema,
  type Challenge,
  type ChallengeAnswer,
  type ChallengeAnswerResult,
  type DeviceContext,
  type EndpointName,
  type RegisterRequest,
  type RegistrationResponse,
  type Session,
  type VerificationMethod,
  type VerificationRequest,
} from './schema.js';

// ---------------------------------------------------------------------------
// Транспорт
// ---------------------------------------------------------------------------

export interface TransportRequest {
  /** Логический эндпоинт из REGISTRATION_ENDPOINTS */
  endpoint: EndpointName;
  /** Тело запроса (логический JSON) */
  body: unknown;
  headers?: Record<string, string>;
}

export type Transport = (req: TransportRequest) => Promise<unknown>;

export interface FetchTransportOptions {
  /** Базовый URL JSON-прокси поверх Janus, напр. "http://localhost:8080" */
  baseUrl: string;
  /** Доп. заголовки (User-Agent и т.п.) */
  headers?: Record<string, string>;
}

/**
 * Готовый транспорт на нативном fetch: POST `${baseUrl}${spec.path}` с JSON-телом.
 * Ответ ожидается как JSON, совпадающий с zod-схемой метода.
 */
export function createFetchTransport(opts: FetchTransportOptions): Transport {
  return async ({ endpoint, body, headers }) => {
    const spec = REGISTRATION_ENDPOINTS[endpoint];
    const res = await fetch(`${opts.baseUrl}${spec.path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...opts.headers,
        ...headers,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`${endpoint}: HTTP ${res.status} ${res.statusText}`);
    }
    return res.json();
  };
}

// ---------------------------------------------------------------------------
// Состояние flow
// ---------------------------------------------------------------------------

export type FlowState =
  | 'idle'
  | 'device_context_set'
  | 'method_chosen'
  | 'submitted'
  | 'challenge_solved'
  | 'channel_verified'
  | 'completed'
  | 'throttled'
  | 'failed';

export class FlowError extends Error {
  constructor(
    message: string,
    readonly state: FlowState,
  ) {
    super(message);
    this.name = 'FlowError';
  }
}

const ENDPOINT_BY_KIND: Record<RegisterRequest['kind'], EndpointName> = {
  username_password: 'registerWithUsernamePassword',
  phone_email: 'registerWithPhoneEmail',
  google: 'registerWithGoogle',
};

// ---------------------------------------------------------------------------
// Клиент
// ---------------------------------------------------------------------------

export class SnapchatRegistrationClient {
  private readonly transport: Transport;

  private state: FlowState = 'idle';
  private deviceContext: DeviceContext | null = null;
  private preferredMethod: VerificationMethod | null = null;
  private challenge: Challenge | null = null;
  private session: Session | null = null;

  constructor(transport: Transport) {
    this.transport = transport;
  }

  // --- наблюдатели ---------------------------------------------------------

  get flowState(): FlowState {
    return this.state;
  }

  getSession(): Session | null {
    return this.session;
  }

  getPreferredMethod(): VerificationMethod | null {
    return this.preferredMethod;
  }

  // --- шаги flow -----------------------------------------------------------

  /** Шаг 0: сформировать профиль клиента для сервера. */
  async setDeviceContext(ctx: DeviceContext): Promise<void> {
    this.deviceContext = deviceContextSchema.parse(ctx);
    if (this.state === 'idle') this.state = 'device_context_set';
  }

  /** Шаг 1: сервер сам решает, какой канал верификации нужен. */
  async getPreferredVerificationMethod(): Promise<VerificationMethod> {
    const ctx = this.#requireContext();
    const raw = await this.#call('getPreferredVerificationMethod', { deviceContext: ctx });
    const parsed = verificationMethodResponseSchema.parse(raw);
    this.preferredMethod = parsed.method;
    if (this.state === 'device_context_set') this.state = 'method_chosen';
    return parsed.method;
  }

  /** Шаг 2: заявка на регистрацию. Возвращает требования сервера, а не аккаунт. */
  async register(req: RegisterRequest): Promise<RegistrationResponse> {
    const ctx = this.#requireContext();
    const parsed = registerRequestSchema.parse(req);
    const endpoint = ENDPOINT_BY_KIND[parsed.kind];
    const raw = await this.#call(endpoint, { ...parsed, deviceContext: ctx });
    const res = registrationResponseSchema.parse(raw);

    switch (res.status) {
      case 'registered':
        this.session = res.session;
        this.state = 'completed';
        break;
      case 'challenge_required':
        this.challenge = res.challenge;
        this.state = 'submitted';
        break;
      case 'throttled':
        this.state = 'throttled';
        break;
      case 'rejected':
        this.state = 'failed';
        break;
    }
    return res;
  }

  /** Шаг 3: решить challenge; при успехе сервер назначает верификацию канала. */
  async answerChallenge(answer: ChallengeAnswer): Promise<ChallengeAnswerResult> {
    if (!this.challenge) {
      throw new FlowError('Нет активного challenge: сначала выполните register()', this.state);
    }
    const parsed = challengeAnswerSchema.parse(answer);
    const raw = await this.#call('answerChallenge', {
      ...parsed,
      deviceContext: this.deviceContext,
    });
    const res = challengeAnswerResultSchema.parse(raw);

    if (res.status === 'accepted') {
      this.challenge = null;
      this.state = 'challenge_solved';
    } else {
      this.state = 'failed';
    }
    return res;
  }

  /** Шаг 4a: запросить одноразовый код на канал (email/SMS). */
  async sendVerificationCode(channel?: 'email' | 'sms'): Promise<VerificationRequest> {
    const raw = await this.#call('sendChannelVerificationCode', {
      channel,
      deviceContext: this.deviceContext,
    });
    return verificationRequestSchema.parse(raw);
  }

  /** Шаг 4b: подтвердить код -> выдаётся snap token + session. */
  async verifyChannel(code: string): Promise<Session> {
    const raw = await this.#call('verifyChannel', {
      code,
      deviceContext: this.deviceContext,
    });
    const session = sessionSchema.parse(raw);
    this.session = session;
    this.state = 'channel_verified';
    return session;
  }

  /** Проверка сессии (legacy `/scauth/validate`). */
  async validateSession(): Promise<boolean> {
    const snapToken = this.session?.snapToken;
    if (!snapToken) {
      throw new FlowError('Сессии ещё нет: завершите регистрацию', this.state);
    }
    const raw = await this.#call('validateSession', { snapToken });
    const parsed = z_object_valid(raw);
    return parsed.valid;
  }

  // --- оркестратор ---------------------------------------------------------

  /**
   * Полностью пройти flow регистрации «в один вызов».
   * Решение челленджа и код верификации подаются снаружи —
   * их не может выдать клиент, их выдаёт сервер/человек.
   */
  async registerAndActivate(input: {
    deviceContext: DeviceContext;
    register: RegisterRequest;
    /** Вызывается, когда сервер потребовал challenge */
    solveChallenge: (challenge: Challenge) => Promise<ChallengeAnswer>;
    /** Код из письма/SMS */
    code: string;
  }): Promise<Session> {
    await this.setDeviceContext(input.deviceContext);
    await this.getPreferredVerificationMethod();

    const res = await this.register(input.register);
    if (res.status === 'registered') return res.session;
    if (res.status === 'throttled') {
      throw new FlowError(`Throttled: повторить через ${res.retryAfterSec} c`, this.state);
    }
    if (res.status === 'rejected') {
      throw new FlowError(`Отказ: ${res.reason}`, this.state);
    }

    const answer = await input.solveChallenge(res.challenge);
    const solved = await this.answerChallenge(answer);
    if (solved.status === 'rejected') {
      throw new FlowError(`Challenge отклонён: ${solved.reason}`, this.state);
    }

    return this.verifyChannel(input.code);
  }

  // --- внутреннее ----------------------------------------------------------

  #requireContext(): DeviceContext {
    if (!this.deviceContext) {
      throw new FlowError('Сначала вызовите setDeviceContext()', this.state);
    }
    return this.deviceContext;
  }

  async #call(endpoint: EndpointName, body: unknown): Promise<unknown> {
    return this.transport({ endpoint, body });
  }
}

// маленький хелпер, чтобы не тянуть z в рантайм-типы
function z_object_valid(raw: unknown): { valid: boolean } {
  if (typeof raw === 'object' && raw !== null && 'valid' in raw) {
    return { valid: Boolean((raw as { valid: unknown }).valid) };
  }
  return { valid: false };
}
