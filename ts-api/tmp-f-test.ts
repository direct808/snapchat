/**
 * tmp-f-test.ts — диагностика i.f / i.b в Nox: /warm + вариации полей g4y.
 * Удалить после отладки.
 */
import crypto from 'node:crypto';
import { strField, intField, bytesField, subField } from './src/proto.js';

const BASE = process.env.ATT_ORACLE ?? 'http://127.0.0.1:8799';
const SLASH = '/snapchat.janus.api/RegistrationService/RegisterWithUsernamePassword';
const KJ3 = subField(4, Buffer.alloc(0));

for (let i = 0; i < 15; i++) {
  try {
    const r = await fetch(BASE + '/health');
    if ((await r.text()).trim() === 'ok') break;
  } catch { /* ещё живёт */ }
  await new Promise((res) => setTimeout(res, 2000));
}

async function post(path: string, body: string): Promise<string> {
  const t0 = Date.now();
  try {
    const res = await fetch(BASE + path, {
      method: 'POST',
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body,
    });
    const text = await res.text();
    console.log(`${path} -> ${res.status} len=${text.length} ${Date.now() - t0}ms ${text.slice(0, 90)}`);
    return text;
  } catch (e) {
    console.log(`${path} -> FAIL ${Date.now() - t0}ms ${(e as Error).message}`);
    return '';
  }
}

async function postRetry(path: string, body: string): Promise<string> {
  let out = await post(path, body);
  if (!out) {
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const r = await fetch(BASE + '/health');
        if ((await r.text()).trim() === 'ok') break;
      } catch { /* поднимается */ }
    }
    out = await post(path, body);
  }
  return out;
}

async function get(path: string): Promise<string> {
  const t0 = Date.now();
  try {
    const res = await fetch(BASE + path);
    const text = await res.text();
    console.log(`GET ${path} -> ${res.status} ${Date.now() - t0}ms ${text.slice(0, 110)}`);
    return text;
  } catch (e) {
    console.log(`GET ${path} -> FAIL ${Date.now() - t0}ms ${(e as Error).message}`);
    return '';
  }
}

async function waitAlive(maxMs = 20000): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    try {
      const r = await fetch(BASE + '/health');
      if ((await r.text()).trim() === 'ok') return true;
    } catch { /* поднимается */ }
    await new Promise((res) => setTimeout(res, 1000));
  }
  return false;
}

// 0. жив ли оракул
if (!(await waitAlive())) console.log('!! оракул не поднялся — проверяем Nox/adb forward');

// 1. warmup поштучно: SIGSEGV убивает процесс → ждём рестарт → следующий
console.log('== /warm поштучно ==');
for (const fn of 'abcdefgh') {
  let out = await get('/warm?fn=' + fn);
  if (!out) {
    // краш: ждём рестарт сервиса и повторяем ещё раз (ловим гонки)
    const ok = await waitAlive();
    out = ok ? await get('/warm?fn=' + fn) : '';
    if (!out) console.log(`GET /warm?fn=${fn} -> DEAD (два раза подряд краш)`);
  }
}

// 2. вариации f2+f3
const f1 = strField(1, 'testuser');
const f2 = strField(2, SLASH);
const f2s = strField(2, '/x');
const f3 = intField(3, 2);
const f3z = intField(3, 0);
const f3o = intField(3, 1);
const f4 = KJ3;
const f5e = bytesField(5, Buffer.alloc(0));
const f5r = bytesField(5, crypto.randomBytes(16));

const cases: Array<[string, Buffer]> = [
  ['f3+f2 (reverse)', Buffer.concat([f3, f2])],
  ['f2+f3(0)', Buffer.concat([f2, f3z])],
  ['f2+f3(1)', Buffer.concat([f2, f3o])],
  ['f2short+f3', Buffer.concat([f2s, f3])],
  ['f2+f4', Buffer.concat([f2, f4])],
  ['f2+f5e', Buffer.concat([f2, f5e])],
  ['f3+f4', Buffer.concat([f3, f4])],
  ['f4+f5e', Buffer.concat([f4, f5e])],
  ['f1+f2+f3', Buffer.concat([f1, f2, f3])],
  ['f2+f3 (base)', Buffer.concat([f2, f3])],
];

for (const [name, b] of cases) {
  console.log(`== ${name} (${b.length}B) ==`);
  await postRetry('/f', b.toString('base64'));
}

console.log('== /b sanity ==');
const keyHex = ((await (await fetch(BASE + '/key')).json()) as { hex: string }).hex;
await postRetry('/b', JSON.stringify({ in: Buffer.concat([f2, f3, f4, f5e]).toString('base64'), key: keyHex }));
