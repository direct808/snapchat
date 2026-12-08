/**
 * HTTP-клиент att-oracle — Android-приложения `../att-app` (порт 8799).
 *
 * Оракул отдаёт настоящие device-значения нативных примитивов libscplugin.so
 * (`xaif.i.f` / `xaif.i.b`), которые из Node не воспроизвести (обфусцированный
 * arm64-код; RESEARCH_REPORT.md §7 H6, §9).
 *
 * Подключение: устройство (телефон/эмулятор/Nox) + `adb forward tcp:8799 tcp:8799`
 * → http://127.0.0.1:8799 (или LAN-IP устройства, порт тот же).
 */

export interface OracleKey {
  len: number;
  hex: string;
  b64: string;
}

export class AttOracle {
  constructor(private readonly baseUrl = 'http://127.0.0.1:8799') {}

  private async post(path: string, body: string): Promise<string> {
    const res = await fetch(this.baseUrl + path, {
      method: 'POST',
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body,
    });
    const text = (await res.text()).trim();
    if (!res.ok) throw new Error(`att-oracle ${path}: HTTP ${res.status}: ${text}`);
    return text;
  }

  /** Жив ли оракул. */
  async health(): Promise<boolean> {
    try {
      const res = await fetch(this.baseUrl + '/health');
      return res.ok && (await res.text()).trim() === 'ok';
    } catch {
      return false;
    }
  }

  /** Static key64 устройства (`xaif.i.i`). */
  async key(): Promise<OracleKey> {
    const res = await fetch(this.baseUrl + '/key');
    if (!res.ok) throw new Error(`att-oracle /key: HTTP ${res.status}`);
    return (await res.json()) as OracleKey;
  }

  /** `xaif.i.f(input)` — attestation payload по байтам g4y-прото. */
  async payload(input: Buffer): Promise<Buffer> {
    const out = await this.post('/f', input.toString('base64'));
    return Buffer.from(out, 'base64');
  }

  /** `xaif.i.b(input, key)` — подпись payload. */
  async sign(input: Buffer, key: string): Promise<Buffer> {
    const out = await this.post('/b', JSON.stringify({ in: input.toString('base64'), key }));
    return Buffer.from(out, 'base64');
  }
}
