/**
 * Минимальный protobuf wire-кодек и билдеры/парсеры сообщений Janus.
 *
 * Proto-схем в APK нет — поля восстановлены реверсом (jadx) и верифицированы
 * живым сервером в пробах `reg-probe{,2..11}.mjs` (см. ../RESEARCH_REPORT.md §4).
 *
 * Раскладка полей:
 *  - `afn0` — запрос RegisterWithUsernamePassword (`zx20.b()`/`vx20.apply`)
 *  - `ugn0` — device/attestation-блок
 *  - `fqu`/`qlu` — Fidelius-ключи (рецепт `fb4.apply` case 28)
 *  - `bfn0` — ответ (статусы 1/2/4/5/7/9/11..21, текст в `fks.f1`)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';

// ---------------------------------------------------------------------------
// Примитивы wire-кодека
// ---------------------------------------------------------------------------

/** Varint (LEB128). */
export function varint(n: number | bigint): Buffer {
  let x = BigInt(n);
  const out: number[] = [];
  while (x > 127n) {
    out.push(Number(x & 127n) | 0x80);
    x >>= 7n;
  }
  out.push(Number(x));
  return Buffer.from(out);
}

/** Tag = (field << 3) | wire. */
export function tag(field: number, wire: number): Buffer {
  return varint(field * 8 + wire);
}

/** string-поле (wire 2). */
export function strField(field: number, s: string): Buffer {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([tag(field, 2), varint(b.length), b]);
}

/** varint-поле (wire 0). */
export function intField(field: number, v: number | bigint): Buffer {
  return Buffer.concat([tag(field, 0), varint(v)]);
}

/** bytes-поле (wire 2). */
export function bytesField(field: number, b: Buffer): Buffer {
  return Buffer.concat([tag(field, 2), varint(b.length), b]);
}

/** вложенное сообщение (wire 2). */
export function subField(field: number, x: Buffer): Buffer {
  return bytesField(field, x);
}

export interface WireField {
  field: number;
  wire: number;
  /** varint-значение (wire 0) */
  int?: bigint;
  /** length-delimited значение (wire 2) */
  bytes?: Buffer;
}

function readVarint(buf: Buffer, offset: number): { value: bigint; next: number } {
  let i = offset;
  let value = 0n;
  let shift = 0n;
  while (i < buf.length) {
    const b = buf[i];
    i += 1;
    value |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7n;
  }
  return { value, next: i };
}

/** Полный обход полей сообщения (wire 0/2; wire 1/5 пропускаются). */
export function walkFields(buf: Buffer): WireField[] {
  const fields: WireField[] = [];
  let i = 0;
  while (i < buf.length) {
    const key = readVarint(buf, i);
    i = key.next;
    const field = Number(key.value >> 3n);
    const wire = Number(key.value & 7n);
    if (wire === 0) {
      const v = readVarint(buf, i);
      i = v.next;
      fields.push({ field, wire, int: v.value });
    } else if (wire === 2) {
      const len = readVarint(buf, i);
      i = len.next;
      const n = Number(len.value);
      const bytes = buf.subarray(i, i + n);
      i += n;
      fields.push({ field, wire, bytes });
    } else {
      i += wire === 1 ? 8 : 4;
      fields.push({ field, wire });
    }
  }
  return fields;
}

// ---------------------------------------------------------------------------
// Fidelius-ключи (qlu/fqu)
// ---------------------------------------------------------------------------

export interface FideliusKeys {
  /** SubjectPublicKeyInfo DER (91 байт для P-256) */
  spki: Buffer;
  /** iwek seed (32 байта) */
  seed: Buffer;
}

/** Сгенерировать новую пару P-256 + seed (iwek). */
export function generateFideliusKeys(): FideliusKeys {
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = Buffer.from(publicKey.export({ type: 'spki', format: 'der' }));
  const seed = crypto.randomBytes(32);
  return { spki, seed };
}

/**
 * Загрузить ключи из файла (формат `{spki, seed}` hex, совместим с
 * reg-keys.json) или сгенерировать и сохранить. App персистит ключи между
 * запусками — «новое устройство = подозрительно» не проверялось (probe7 T1/T2),
 * но персист ближе к реальному поведению клиента.
 */
export function loadOrGenerateFideliusKeys(file?: string): FideliusKeys {
  if (!file) return generateFideliusKeys();
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { spki: string; seed: string };
    return { spki: Buffer.from(raw.spki, 'hex'), seed: Buffer.from(raw.seed, 'hex') };
  } catch {
    const keys = generateFideliusKeys();
    fs.writeFileSync(
      file,
      JSON.stringify({ spki: keys.spki.toString('hex'), seed: keys.seed.toString('hex') }, null, 2),
    );
    return keys;
  }
}

/**
 * `qlu{f2 = fqu}` — рецепт из `fb4.apply` case 28 (RESEARCH_REPORT.md §4.3):
 *   fqu.f1 = pubKeyDER[26..91] (raw point P-256)
 *   fqu.f2 = HMAC-SHA256(key = seed, msg = pubKeyDER)
 *   fqu.f3 = seed
 *   fqu.f4 = version (10; 9 при tweak `slu.s0`)
 */
export function buildQlu(keys: FideliusKeys, version = 10): Buffer {
  const rawPoint = keys.spki.subarray(26, 91);
  const mac = crypto.createHmac('sha256', keys.seed).update(keys.spki).digest();
  const fqu = Buffer.concat([
    bytesField(1, rawPoint),
    bytesField(2, mac),
    bytesField(3, keys.seed),
    intField(4, version),
  ]);
  return subField(2, fqu);
}

// ---------------------------------------------------------------------------
// Запрос RegisterWithUsernamePassword (afn0)
// ---------------------------------------------------------------------------

export interface Afng0DeviceParams {
  /** Стабильный client_id (`iwd.b()`, persisted на устройстве) */
  clientId: string;
  /** Готовые `qlu`-байты (fidelius) */
  qlu: Buffer;
  /** dot-путь метода — кладётся в f12 (g4y-блок, «подписанная attestation») */
  path: string;
  /** ugn0.f11 = dsp.f1 — mushroom device token */
  mushroomToken?: string;
  /** ugn0.f19 — cloudAccountId */
  cloudAccountId?: string;
  /**
   * ugn0.f12 — готовый attestation payload (обычно `xaif.i.f(g4y)` с устройства
   * через att-oracle, probe14). Если задан — заменяет встроенный blob.
   */
  f12?: Buffer;
}

export interface Afng0Params {
  firstName: string;
  lastName: string;
  username: string;
  password: string;
  birthday: { year: number; month: number; day: number };
  /** Страна (upper), напр. "US" */
  country: string;
  timezone: string;
  device: Afng0DeviceParams;
  /** afn0.f16 (`qt70.o0`), default 1 */
  f16?: number;
  /** afn0.f17 — SIM-state (`rnt0.ordinal()`), default 6 */
  simState?: number;
}

const uuid = (): string => crypto.randomUUID();

/** Собрать `afn0` (проверено probe2 H / probe7 T3 — сервер отвечает grpc=0). */
export function buildAfng0(p: Afng0Params): Buffer {
  const zae = Buffer.concat([
    strField(1, ''),
    strField(2, ''),
    intField(3, 389),
    bytesField(4, crypto.randomBytes(24)),
  ]);
  // f12 = g4y{f2=path, f3=2(REGISTER), f5=random} — «подписанная» native-версия
  // unverifiable из Node, но сервер принимает и такой blob (probe2 K: без f12 — InvalidAppParams).
  // probe14: device.f12 — настоящий payload `xaif.i.f(g4y)` с устройства (att-oracle).
  const f12 =
    p.device.f12 ??
    Buffer.concat([strField(2, p.device.path), intField(3, 2), bytesField(5, crypto.randomBytes(16))]);
  const k561 = bytesField(2, crypto.randomBytes(16)); // vendor attestation (dummy)
  const dsp = subField(1, strField(1, p.device.mushroomToken ?? `mushroom-${uuid()}`));

  const ugn0 = Buffer.concat([
    strField(1, p.device.clientId),
    strField(2, uuid()),
    strField(4, uuid()),
    strField(8, uuid()),
    strField(3, uuid()),
    subField(7, zae),
    subField(9, Buffer.alloc(0)), // dgh0 (пустой)
    subField(10, p.device.qlu), // fidelius
    dsp, // f11
    bytesField(12, f12), // f12 — обязательное (probe2 K)
    intField(15, 1), // flow id: 1 = username/password
    bytesField(16, k561), // f16 — repeated bytes (unpacked)
    strField(19, p.device.cloudAccountId ?? `cloudacct-${uuid()}`),
  ]);

  const k7m = Buffer.concat([
    intField(1, p.birthday.year),
    intField(2, p.birthday.month),
    intField(3, p.birthday.day),
  ]);

  return Buffer.concat([
    strField(1, p.firstName),
    strField(2, p.lastName),
    strField(3, p.username),
    strField(4, p.password),
    subField(5, k7m),
    strField(6, p.country.toUpperCase()),
    strField(7, p.timezone),
    intField(8, 0), // flavor (cq2.K)
    subField(15, ugn0),
    intField(16, p.f16 ?? 1),
    intField(17, p.simState ?? 6),
    subField(18, intField(1, 0)), // q4f {f1=false}
  ]);
}

// ---------------------------------------------------------------------------
// Запрос GetPreferredVerificationMethod (jiy)
// ---------------------------------------------------------------------------

/** `jiy{f1=p43{...}, f2=country, f3=appVersion}` — recipe probe6 S7 (grpc=0, пустой kiy). */
export function buildJiy(p: { clientId: string; country: string; appVersion: string }): Buffer {
  const p43 = Buffer.concat([
    strField(1, p.clientId),
    strField(2, uuid()),
    strField(4, 'kch0-a'),
    strField(5, uuid()),
  ]);
  return Buffer.concat([subField(1, p43), strField(2, p.country.toUpperCase()), strField(3, p.appVersion)]);
}

// ---------------------------------------------------------------------------
// Ответ (bfn0)
// ---------------------------------------------------------------------------

export interface Bfn0 {
  /** `bfn0.t` — 1 успех; 2/4/5/7 challenge (device attestation); 9 COS; 11..21 отказ */
  status: number | null;
  /** Текст отказа/уведомления (`fks.f1`), напр. «…Support code: SS03» */
  text: string | null;
  /** oneof-полезная нагрузка: c48(успех), uk2/zud/ywd/ix2 (challenge), I (COS) */
  oneof: { field: number; bytes: Buffer } | null;
}

/** Разобрать `bfn0` (см. RESEARCH_REPORT.md §4.4). */
export function parseBfn0(payload: Buffer): Bfn0 {
  const out: Bfn0 = { status: null, text: null, oneof: null };
  for (const f of walkFields(payload)) {
    if (f.field === 1 && f.wire === 0 && f.int !== undefined) {
      out.status = Number(f.int);
    } else if (f.field === 10 && f.wire === 2 && f.bytes) {
      for (const g of walkFields(f.bytes)) {
        if (g.field === 1 && g.wire === 2 && g.bytes) out.text = g.bytes.toString('utf8');
      }
    } else if (f.field >= 2 && f.field <= 9 && f.wire === 2 && f.bytes) {
      out.oneof = { field: f.field, bytes: f.bytes };
    }
  }
  return out;
}