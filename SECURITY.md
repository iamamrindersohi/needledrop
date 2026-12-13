# Security

NeedleDrop is built to keep a personal music library private:

- Only the access gateway (`access.mjs`) sits behind your public proxy or tunnel (`Caddy`, `Cloudflare Tunnel`, or `Tailscale`). Both Node services listen exclusively on `127.0.0.1`.
- Passwords are stored as salted PBKDF2-SHA256 hashes (600,000 iterations). Share links are stored as SHA-256 hashes and verified in constant time (`timingSafeEqual`).
- Sessions are HMAC-SHA256 signed `__Host-` cookies (`Secure`, `HttpOnly`, `SameSite=Lax`, 1-year rolling lifetime renewed at most weekly on page visits). `npm run setup -- --logout-all` rotates `sessionKey` to sign every device out immediately.
- Sign-in is rate limited (8 failed attempts per minute) and enforces same-origin `POST` requests.
- Every response enforces `Cache-Control: private` so shared caches or CDNs never retain your audio files.
- Strict Content-Security-Policy, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow, noarchive`, `robots.txt` disallow-all, and strict `Host` allow-list (normalizing `:443`).

Never commit `config/*.json`, your personal `music/` folder, or `data/`. `.gitignore` blocks them by default.

If you find a vulnerability, please open a private security advisory on GitHub instead of a public issue.
