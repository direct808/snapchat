import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

// Local oracle only: this test never contacts Snapchat or registers accounts.
const base = process.env.ATT_ORACLE ?? 'http://127.0.0.1:8799';

async function request(path, body) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'text/plain; charset=utf-8' },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const text = (await response.text()).trim();
  assert.equal(response.status, 200, `${path}: ${text.slice(0, 200)}`);
  return text;
}

function decode(text, label) {
  const value = Buffer.from(text, 'base64');
  assert(value.length > 0, `${label}: empty result`);
  assert.equal(value.toString('base64'), text, `${label}: invalid base64`);
  return value;
}

function field(number, bytes) {
  assert(bytes.length < 128);
  return Buffer.concat([Buffer.from([(number << 3) | 2, bytes.length]), bytes]);
}

assert.equal(await request('/health'), 'ok');
const key = JSON.parse(await request('/key'));
assert.equal(key.len, 64);
assert.match(key.hex, /^[0-9a-f]{128}$/);
assert.equal(decode(key.b64, '/key').toString('hex'), key.hex);

const path = field(2, Buffer.from('/snapchat.janus.api/RegistrationService/RegisterWithUsernamePassword'));
const operation = Buffer.from([0x18, 2]);
const emptyContext = field(4, Buffer.alloc(0));
const forms = [
  ['P1', Buffer.concat([path, operation, emptyContext, field(5, randomBytes(16))])],
  ['P2', Buffer.concat([path, operation, emptyContext, field(5, Buffer.alloc(0))])],
  ['P3', Buffer.concat([path, operation, field(5, randomBytes(16))])],
  ['P4', Buffer.concat([field(1, Buffer.from('local-smoke-test')), path, operation])],
];

async function check([name, input]) {
  const payloadText = await request('/f', input.toString('base64'));
  const payload = decode(payloadText, '/f');
  const signature = decode(await request('/b', JSON.stringify({ in: payloadText, key: key.hex })), '/b');
  assert.equal(await request('/health'), 'ok');
  console.log(`${name}: input=${input.length}B payload=${payload.length}B signature=${signature.length}B`);
}

// Payload includes runtime state; repeatability means successful calls, not identical bytes.
for (let round = 0; round < 2; round++) {
  for (const form of forms) await check(form);
}
await Promise.all(forms.map(check));
assert.equal(await request('/health'), 'ok');
console.log('PASS: /key, 12 payload/signature pairs, and health after every pair');
