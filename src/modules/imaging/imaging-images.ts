import { AiImage } from '../ai/ai-types';

/**
 * Loads a study's images for the AI read. A study stores where its images are:
 * a path on the web app ("/demo/chest-xray-pa.jpg"), a full URL on the web app,
 * or an inline data: URL. Other hosts are not fetched, so a stored URL cannot make
 * the server call arbitrary addresses. The only other host is Wikimedia Commons, where the
 * sample studies' public images live.
 */

const IMAGE_HOSTS = ['https://upload.wikimedia.org'];

export const MAX_IMAGES = 4;
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;

type Fetcher = (url: string, init: { signal: AbortSignal; headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; headers: { get(n: string): string | null }; arrayBuffer(): Promise<ArrayBuffer> }>;

/** The study's image locations, first image first, without repeats. */
export function imageSources(study: { slices?: string[]; thumbnailUrl?: string }): string[] {
  const all = [...(study.slices ?? []), study.thumbnailUrl ?? ''].map((s) => s.trim()).filter(Boolean);
  return [...new Set(all)].slice(0, MAX_IMAGES);
}

/** The URL to fetch, or null when the source is not on an allowed origin. */
export function resolveSource(src: string, origins: string[]): string | null {
  if (!origins.length) return null;
  try {
    const url = new URL(src, origins[0]);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return [...origins, ...IMAGE_HOSTS].some((o) => new URL(o).origin === url.origin) ? url.href : null;
  } catch {
    return null;
  }
}

function mediaType(t: string | null | undefined): AiImage['mediaType'] | null {
  const m = (t ?? '').split(';')[0].trim().toLowerCase();
  const n = m === 'image/jpg' ? 'image/jpeg' : m;
  return (TYPES as readonly string[]).includes(n) ? (n as AiImage['mediaType']) : null;
}

export async function loadImage(src: string, origins: string[], fetcher: Fetcher = fetch as unknown as Fetcher): Promise<AiImage> {
  const data = /^data:([^;,]+);base64,(.+)$/s.exec(src);
  if (data) {
    const type = mediaType(data[1]);
    if (!type) throw new Error('unsupported image type');
    if ((data[2].length * 3) / 4 > MAX_BYTES) throw new Error('image too large');
    return { mediaType: type, data: data[2] };
  }
  const url = resolveSource(src, origins);
  if (!url) throw new Error('image is not on the web app');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const res = await fetcher(url, { signal: ctrl.signal, headers: { 'User-Agent': 'MediOS/1.0 (imaging AI read)' } });
    if (!res.ok) throw new Error(`image not found (${res.status})`);
    const type = mediaType(res.headers.get('content-type'));
    if (!type) throw new Error('not an image');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('image too large');
    return { mediaType: type, data: buf.toString('base64') };
  } finally {
    clearTimeout(timer);
  }
}
