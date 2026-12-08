/**
 * Пример: полная регистрация через SnapchatRegistrationClient.
 *
 * Запуск:  npm run example   (tsx example.ts)
 *
 * Здесь используется тестовая заглушка транспорта, имитирующая серверную
 * часть Janus flow. На живом сервере — createFetchTransport({ baseUrl }),
 * где baseUrl — ваш JSON-прокси поверх gRPC Janus.
 */
import {
  SnapchatRegistrationClient,
  FlowError,
  type Transport,
  type TransportRequest,
  type Challenge,
  type VerificationRequest,
} from './src/index.js';

/** Заглушка «сервера»: детерминированно отвечает на каждый эндпоинт. */
const stubTransport: Transport = async (req: TransportRequest): Promise<unknown> => {
  switch (req.endpoint) {
    case 'getPreferredVerificationMethod':
      return { method: 'email', reason: 'new device, email preferred' };

    case 'registerWithUsernamePassword':
      // Сервер не создаёт аккаунт — возвращает требования
      return {
        status: 'challenge_required',
        challenge: {
          token: 'chal_9f3a…0c1d',
          type: 'proof_of_human',
          difficulty: 72,
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        },
      };

    case 'answerChallenge':
      return {
        status: 'accepted',
        verification: {
          channel: 'email',
          destination: 'd***@example.com',
          ttlSec: 600,
        } satisfies VerificationRequest,
      };

    case 'verifyChannel':
      return {
        snapToken: 'snap_token_…0cdef',
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        scopes: ['snap_token/api/api-gateway'],
      };

    case 'validateSession':
      return { valid: true };

    default:
      throw new Error(`stub: неизвестный эндпоинт ${req.endpoint}`);
  }
};

async function main(): Promise<void> {
  const client = new SnapchatRegistrationClient(stubTransport);

  console.log('flow state:', client.flowState);

  const session = await client.registerAndActivate({
    deviceContext: {
      appVersion: '14.33.1.0',
      os: 'android',
      osVersion: '14',
      deviceId: 'device-uuid-123',
      locale: 'ru-RU',
      region: 'RU',
      timezone: 'Europe/Moscow',
    },
    register: {
      kind: 'username_password',
      username: 'new_snapchatter',
      password: 's3cret-password',
      birthday: '2000-05-17',
    },
    solveChallenge: async (challenge: Challenge) => {
      console.log(`challenge required: ${challenge.type}, difficulty ${challenge.difficulty}`);
      return { token: challenge.token, solution: 'human-proof-token' };
    },
    code: '482913',
  });

  console.log('flow state:', client.flowState);
  console.log('preferred method:', client.getPreferredMethod());
  console.log('session:', session);
  console.log('validateSession:', await client.validateSession());

  // Демонстрация ошибок flow
  const fresh = new SnapchatRegistrationClient(stubTransport);
  try {
    await fresh.getPreferredVerificationMethod();
  } catch (e) {
    if (e instanceof FlowError) {
      console.log(`FlowError: "${e.message}" (state=${e.state})`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
