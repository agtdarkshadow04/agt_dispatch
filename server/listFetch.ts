/**
 * Fetching a public list (#11, plan §5.3, spec §10.10): `ListFetcher` is the only code besides `IamClient` and
 * `DiscordClient` that makes an outbound request. One `GET` with no cookies or credentials, no redirects, a timeout, a
 * size limit and the expected media types; never retried. The caller parses the text and applies it (FET-3, FET-4).
 */
import type { AppContext } from './context';

/** Why a fetch failed (FET-6); never the answer's body. */
export type FetchReason = 'timeout' | 'network' | `http_${number}` | 'too_large' | 'media_type' | 'invalid_text' | 'invalid_entries';

export type FetchResult = { ok: true; text: string } | { ok: false; reason: FetchReason };

/** The lists this app fetches, with the media types each accepts (FET-2). */
const LISTS = {
  civilizations: { accept: ['text/csv', 'text/plain'] },
} as const;

export type ListName = keyof typeof LISTS;

class TooLarge extends Error {}

const isTimeout = (error: unknown) => error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

export class ListFetcher {
  readonly url: string | null;
  private readonly timeoutSeconds: number;
  private readonly maxBytes: number;
  private readonly accept: readonly string[];

  constructor(context: AppContext, list: ListName, private readonly fetchImpl: typeof fetch = fetch) {
    const config = context.config[list];
    this.url = config.sourceUrl;
    this.timeoutSeconds = config.timeoutSeconds;
    this.maxBytes = config.maxBytes;
    this.accept = LISTS[list].accept;
  }

  /** False while `<list>.sourceUrl` is empty: nothing is fetched (FET-1). */
  get available(): boolean {
    return this.url !== null;
  }

  /** One `GET` (FET-2), and the answer checked as text (FET-3): valid UTF-8, no NUL bytes, a BOM dropped. */
  async fetchText(): Promise<FetchResult> {
    if (!this.url) return { ok: false, reason: 'network' };
    let response: Response;
    let bytes: Buffer;
    try {
      response = await this.fetchImpl(this.url, {
        method: 'GET',
        headers: { accept: this.accept.join(', ') },
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(this.timeoutSeconds * 1000),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return { ok: false, reason: `http_${response.status}` };
      }
      const mediaType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (!this.accept.includes(mediaType)) {
        await response.body?.cancel();
        return { ok: false, reason: 'media_type' };
      }
      bytes = await this.readBytes(response);
    } catch (error) {
      if (error instanceof TooLarge) return { ok: false, reason: 'too_large' };
      if (isTimeout(error)) return { ok: false, reason: 'timeout' };
      // A redirect, a refused connection, a TLS or DNS failure: none of them is the list's content.
      return { ok: false, reason: 'network' };
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    } catch {
      return { ok: false, reason: 'invalid_text' };
    }
    if (text.includes('\0')) return { ok: false, reason: 'invalid_text' };
    return { ok: true, text };
  }

  /** At most `maxBytes`: a larger answer fails the fetch (FET-2). */
  private async readBytes(response: Response): Promise<Buffer> {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > this.maxBytes) {
      await response.body?.cancel();
      throw new TooLarge();
    }
    if (!response.body) return Buffer.alloc(0);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > this.maxBytes) {
        await reader.cancel();
        throw new TooLarge();
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
}
