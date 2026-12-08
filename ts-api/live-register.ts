/**
 * Живой прогон против gcp.api.snapchat.com (gRPC/protobuf Janus).
 *
 * Запуск:  npm run live   (tsx live-register.ts)
 *
 * Ожидаемый результат на 2026-12-06: register → status=20 «SS03 — suspicious
 * activity» (см. ../RESEARCH_REPORT.md §7): клиентский рецепт вычерпан 11 пробами,
 * остаются device-bound native Argos и IP-репутация.
 *
 * Fidelius-ключи персистятся в %TEMP%/snapchat-reg-keys.json — повторные запуски
 * используют ту же пару (как приложение персистит ключи между сессиями).
 */
import os from 'node:os';
import path from 'node:path';
import { SnapchatRegistrationClient, createJanusTransport } from './src/index.js';

const keyFile = path.join(os.tmpdir(), 'snapchat-reg-keys.json');

const transport = createJanusTransport({
  host: 'gcp.api.snapchat.com',
  locale: 'en-US',
  keyFile,
});

const client = new SnapchatRegistrationClient(transport);

// Username: ≤15 симв., максимум один разделитель из -_. (правила status 18).
const suffix = String(Date.now()).slice(-6);
const username = `jasmine${suffix}`;

async function main(): Promise<void> {
  await client.setDeviceContext({
    appVersion: '14.33.1.0',
    os: 'android',
    osVersion: '14',
    deviceId: `device-${suffix}`,
    locale: 'en-US',
    region: 'US',
    timezone: 'America/New_York',
  });
  console.log('flow state:', client.flowState);

  // Шаг 1: живой сервер отвечает grpc=0 с пустым kiy (probe6 S7).
  const method = await client.getPreferredVerificationMethod();
  console.log('preferred method:', method);

  // Шаг 2: заявка на регистрацию.
  const res = await client.register({
    kind: 'username_password',
    username,
    password: 'Sunfl0wer!22',
    birthday: '1991-03-08',
  });
  console.log(`register(${username}):`, JSON.stringify(res, null, 2));
  console.log('flow state:', client.flowState);

  if (res.status === 'rejected') {
    const ss03 = res.reason.includes('SS03');
    console.log(
      ss03
        ? '→ SS03: сервер помечает клиента как suspicious (см. RESEARCH_REPORT.md §7)'
        : `→ отказ: ${res.reason}`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});