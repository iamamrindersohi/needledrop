# Security

Turntable is built to keep a personal music library private:

- Only the access gateway (`access.mjs`) should face the internet, and only through a tunnel
  (Cloudflare Tunnel, Tailscale). Both servers listen on `127.0.0.1`.
- Passwords are stored as salted PBKDF2-SHA256 hashes (600,000 iterations). Share links are stored as SHA-256 hashes.
- Sessions are HMAC-signed `__Host-` cookies (`Secure`, `HttpOnly`, `SameSite=Lax`, 30 days).
  `npm run setup -- --logout-all` signs every device out.
- Sign-in is rate limited (8 failed tries per minute) and same-origin only.
- Every response is `private`, so Cloudflare or any shared proxy never stores your music.
- Strict Content-Security-Policy, `nosniff`, `no-referrer`, `noindex`, and an allow-list of host names.

Never commit `config/*.json`, your `music/` folder or `data/`. The `.gitignore` blocks them.

If you find a vulnerability, please open a private security advisory on GitHub instead of a public issue.
