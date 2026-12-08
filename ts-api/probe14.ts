/**
 * probe14 — att-oracle: настоящие x-snapchat-att / x-snapchat-att-sign с устройства.
 *
 * Гипотеза H6 (RESEARCH_REPORT.md §7, §9): SS03 держат device-bound значения
 * native-примитивов `xaif.i.f` / `xaif.i.b` (libscplugin.so, arm64) — из Node
 * не воспроизвести. Android-приложение `../att-app` грузит тот же .so и отдаёт
 * результаты по HTTP (порт 8799).
 *
 * Предусловие:
 *   1. `adb install -r ..\att-app\att-oracle.apk` + запуск приложения;
 *   2. `adb forward tcp:8799 tcp:8799`;
 *   3. `npm run probe14`  (или ATT_ORACLE=http://<lan-ip>:8799).
 *
 * Сценарий:
 *   A. health + key64 устройства;
 *   B. детерминизм: f(x) == f(x);
 *   C. 4 формы g4y → payload = f(bytes) → register с ugn0.f12 = payload,
 *      x-snapchat-att = b64(payload), x-snapchat-att-sign = b64(sign(payload, keyHex));
 *   D. если все SS03 — варианты key для i.b на форме P2.
 *
 * Формы g4y (источники: dap0.b, ij3, kc20.c, RESEARCH_REPORT.md §6.8/§6.12/§9.3):
 *   P1  f2=slashPath, f3=2, f4=kj3(empty), f5=random16  — полный рецепт dap0.b
 *   P2  f2=slashPath, f3=2, f4=kj3(empty), f5=empty     — находит 8 («f5=empty»)
 *   P3  f2=slashPath, f3=2, f5=random16                 — без f4 (форма fake-blob)
 *   P4  f1=username, f2=slashPath, f3=2                 — ij3 (async-ветка ArgosClient)
 */
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  SnapchatRegistrationClient,
  createJanusTransport,
  type RegistrationResponse,
} from './src/index.js';
import { AttOracle } from './src/att-client.js';
import { bytesField, intField, strField, subField } from './src/proto.js';

const keyFile = path.join(os.tmpdir(), 'snapchat-reg-keys.json');
const oracleUrl = process.env.ATT_ORACLE ?? 'http://127.0.0.1:8799';

/** kc20.c(1): slash-путь register-метода — он идёт в g4y.f2 (sx20 → dap0.d). */
const SLASH_PATH = '/snapchat.janus.api/RegistrationService/RegisterWithUsernamePassword';

/** kj3 без правил (m3f.X = empty[0]) → 0 байт; в g4y это f4 = [0x22 0x00]. */
const KJ3_EMPTY = subField(4, Buffer.alloc(0));

interface Form {
  name: string;
  note: string;
  bytes: (username: string) => Buffer;
}

const FORMS: Form[] = [
  {
    name: 'P1',
    note: 'dap0.b: f2=path, f3=2, f4=kj3(empty), f5=random16 (cof-подобный)',
    bytes: () =>
      Buffer.concat([
        strField(2, SLASH_PATH),
        intField(3, 2),
        KJ3_EMPTY,
        bytesField(5, crypto.randomBytes(16)),
      ]),
  },
  {
    name: 'P2',
    note: 'находка 8: f2=path, f3=2, f4=kj3(empty), f5=empty',
    bytes: () =>
      Buffer.concat([strField(2, SLASH_PATH), intField(3, 2), KJ3_EMPTY, bytesField(5, Buffer.alloc(0))]),
  },
  {
    name: 'P3',
    note: 'без f4: f2=path, f3=2, f5=random16 (форма fake-blob, но через native f)',
    bytes: () =>
      Buffer.concat([strField(2, SLASH_PATH), intField(3, 2), bytesField(5, crypto.randomBytes(16))]),
  },
  {
    name: 'P4',
    note: 'ij3 (async-ветка): f1=username, f2=path, f3=2',
    bytes: (username) =>
      Buffer.concat([strField(1, username), strField(2, SLASH_PATH), intField(3, 2)]),
  },
];

const suffix = String(Date.now()).slice(-5);

/** Стабильные device-id на весь прогон — все вызовы от одного «устройства». */
const clientId = `att-oracle-${crypto.randomUUID()}`;
const mushroomToken = `mushroom-${crypto.randomUUID()}`;
const cloudAccountId = `cloudacct-${crypto.randomUUID()}`;

async function registerWith(
  payload: Buffer,
  sign: Buffer | null,
  username: string,
): Promise<RegistrationResponse> {
  const headers: Record<string, string> = {
    'x-snapchat-att': payload.toString('base64'),
  };
  if (sign) headers['x-snapchat-att-sign'] = sign.toString('base64');

  const client = new SnapchatRegistrationClient(
    createJanusTransport({
      host: 'gcp.api.snapchat.com',
      locale: 'en-US',
      keyFile,
      clientId,
      mushroomToken,
      cloudAccountId,
      attestation: { f12: payload, headers },
    }),
  );
  await client.setDeviceContext({
    appVersion: '14.33.1.0',
    os: 'android',
    osVersion: '14',
    deviceId: clientId,
    locale: 'en-US',
    region: 'US',
    timezone: 'America/New_York',
  });
  return client.register({
    kind: 'username_password',
    username,
    password: 'Sunfl0wer!22',
    birthday: '1991-03-08',
  });
}

function verdict(res: RegistrationResponse): string {
  if (res.status === 'registered') return 'SUCCESS';
  if (res.status === 'rejected') {
    if (res.reason.includes('SS03')) return 'SS03';
    return `отказ: ${res.reason.slice(0, 70)}`;
  }
  if (res.status === 'challenge_required') return `challenge(${res.challenge.type})`;
  return `${res.status}`;
}

async function main(): Promise<void> {
  const oracle = new AttOracle(oracleUrl);

  console.log(`== A. att-oracle ${oracleUrl} ==`);
  // Повторы: оракул мог ещё перезапускаться в Nox (AttService START_STICKY)
  let alive = false;
  for (let i = 0; i < 10 && !alive; i++) {
    alive = await oracle.health();
    if (!alive) await new Promise((r) => setTimeout(r, 3000));
  }
  if (!alive) {
    console.error(`оракул не отвечает (${oracleUrl}).`);
    console.error('  1)adb install -r ..\\att-app\\att-oracle.apk');
    console.error('  2)adb shell am start -n com.snap.attoracle/xaif.MainActivity');
    console.error('  3)adb forward tcp:8799 tcp:8799');
    process.exitCode = 1;
    return;
  }
  const key = await oracle.key();
  console.log(`key64: len=${key.len} hex=${key.hex.slice(0, 32)}…`);

  console.log('== B. детерминизм f(x) ==');
  const detInput = FORMS[1].bytes('x');
  const det1 = await oracle.payload(detInput);
  const det2 = await oracle.payload(detInput);
  console.log(`f(x) == f(x): ${det1.equals(det2)}; payload ${det1.length}B`);

  console.log('== C. формы g4y → register ==');
  const results: Array<[string, string]> = [];
  let anySuccess = false;
  let p2Payload: Buffer | null = null;
  for (const form of FORMS) {
    const username = `p14${form.name.toLowerCase()}x${suffix}`.slice(0, 15);
    const g4y = form.bytes(username);
    const payload = await oracle.payload(g4y);
    const sign = await oracle.sign(payload, key.hex);
    if (form.name === 'P2') p2Payload = payload;
    const res = await registerWith(payload, sign, username);
    const v = verdict(res);
    if (res.status === 'registered') anySuccess = true;
    results.push([form.name, v]);
    console.log(`${form.name}  ${v}  f12=${payload.length}B sign=${sign.length}B  (${form.note})`);
  }

  if (!anySuccess && p2Payload) {
    console.log('== D. варианты key для i.b (форма P2) ==');
    const keyVariants: Array<[string, string]> = [
      ['b64', key.b64],
      ['empty', ''],
    ];
    for (const [label, k] of keyVariants) {
      const username = `p14k${label === 'b64' ? 'b' : 'e'}${suffix}`.slice(0, 15);
      const sign = await oracle.sign(p2Payload, k);
      const res = await registerWith(p2Payload, sign, username);
      const v = verdict(res);
      if (res.status === 'registered') anySuccess = true;
      results.push([`D:${label}`, v]);
      console.log(`D:${label}  ${v}`);
    }
  }

  console.log('== итог ==');
  for (const [name, v] of results) console.log(`  ${name.padEnd(7)} ${v}`);
  console.log(
    anySuccess
      ? '→ device-значения att работают: H6 закрывается'
      : '→ SS03 устойчив и к настоящим device-значениям: остаются H2 (IP) / GetTokens-токен / другие входы',
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
