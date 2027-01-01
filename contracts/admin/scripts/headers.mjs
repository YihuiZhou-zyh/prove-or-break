// Security headers of the page. The dev server sends them; build.mjs writes them to dist/vercel.json for hosting.
export function csp(rpcUrls, { meta = false } = {}) {
  const rpc = [...new Set(rpcUrls.map((u) => new URL(u).origin))];
  return [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src 'self'",
    `connect-src 'self' ${rpc.join(' ')}`.trim(), "base-uri 'none'", "form-action 'none'",
    ...(meta ? [] : ["frame-ancestors 'none'"]), // ignored in a <meta> tag, so it must come from the server
    "require-trusted-types-for 'script'", "trusted-types 'none'",
  ].join('; ');
}
export const headersFor = (rpcUrls) => ({
  'Content-Security-Policy': csp(rpcUrls),
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups', // some wallets sign in a popup
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-cache',
});
