import { Agent, fetch as undiciFetch, FormData as UndiciFormData } from "undici";

/**
 * api.long.xyz sits behind Cloudflare bot protection that fingerprints the TLS ClientHello.
 * Node's default OpenSSL cipher order is rejected (403 HTML) while a Chrome-like order passes,
 * so every call to long.xyz and Privy goes through this dispatcher. Node's built-in fetch cannot
 * be pointed at it (different undici instance), hence the explicit undici fetch.
 */
const CHROME_CIPHERS = [
  "TLS_AES_128_GCM_SHA256",
  "TLS_AES_256_GCM_SHA384",
  "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305",
  "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-RSA-AES128-SHA",
  "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256",
  "AES256-GCM-SHA384",
  "AES128-SHA",
  "AES256-SHA",
].join(":");

export const browserDispatcher = new Agent({
  connect: { ciphers: CHROME_CIPHERS, ecdhCurve: "X25519:P-256:P-384", minVersion: "TLSv1.2", timeout: 15_000 },
  keepAliveTimeout: 30_000,
  connections: 8,
});

type GlobalFetch = typeof globalThis.fetch;

/** Drop-in for `fetch` that uses the Chrome-like TLS profile. Build multipart bodies with `multipartForm()`. */
export const browserFetch: GlobalFetch = ((input: string | URL, init?: RequestInit) =>
  undiciFetch(input, {
    ...(init as Parameters<typeof undiciFetch>[1]),
    dispatcher: browserDispatcher,
  })) as unknown as GlobalFetch;

/** undici's own FormData so its fetch serializes the multipart body; global File is accepted as a Blob-like. */
export function multipartForm(field: string, bytes: ArrayBuffer, filename: string, mime: string): FormData {
  const form = new UndiciFormData();
  form.append(field, new File([bytes], filename, { type: mime }));
  return form as unknown as FormData;
}
