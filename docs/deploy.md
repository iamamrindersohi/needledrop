# Deploy on a Linux Server

Deploy NeedleDrop on any Linux machine with systemd (Oracle Cloud *Always Free*, Hetzner, DigitalOcean, home server, or Raspberry Pi). You get:

- `needledrop` and `needledrop-access` running as hardened systemd services (`User=needledrop`, `ProtectSystem=strict`, `ProtectHome=true`),
- **zero exposed Node ports**: both processes bind to `127.0.0.1` only,
- optional direct **Caddy HTTP/3 + BBR kernel tuning** for fastest mobile playback, or zero-open-port **Cloudflare Tunnel / Tailscale**.

```mermaid
flowchart LR
    phone["Phone / Desktop"] -- "HTTPS / HTTP/3" --> edge{{"Direct Caddy TLS<br/>or Tunnel / Tailscale"}}
    edge --> gate["needledrop-access<br/>127.0.0.1:4690"]
    gate --> player["needledrop<br/>127.0.0.1:4680"]
    player --> files[("/opt/needledrop<br/>music · data · config")]
```

## 1. Install Node.js and NeedleDrop

Node.js 20.11 or newer (22 LTS recommended). On Ubuntu or Debian:

```bash
sudo apt-get update && sudo apt-get install -y ca-certificates curl git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version
```

Clone NeedleDrop and install it to `/opt/needledrop` (pass `--with-net-tuning` to apply TCP BBR + 7.5 MB HTTP/3 UDP buffers):

```bash
git clone https://github.com/iamamrindersohi/needledrop.git
cd needledrop
sudo ./deploy/install.sh --with-net-tuning
```

## 2. Settings and Password

```bash
sudo -u needledrop node /opt/needledrop/setup.mjs
```

Follow the prompts for your site name, password, allowed hostnames (Step 5), and optional share link. Only a 600,000-round PBKDF2-SHA256 hash is stored in `/opt/needledrop/config/access.json` (`0600` owned by `needledrop`).

## 3. Add Your Music

Copy your folders into `/opt/needledrop/music/`, one directory per artist (see [naming rules](../README.md#use-your-own-music)):

```bash
rsync -av --progress ~/Music/ you@your-server:/tmp/music-upload/
```

Move into place, set ownership so hard-linking works, and build the catalog:

```bash
sudo rsync -a /tmp/music-upload/ /opt/needledrop/music/ && rm -rf /tmp/music-upload
sudo chown -R needledrop:needledrop /opt/needledrop/music
sudo -u needledrop npm --prefix /opt/needledrop run build
```

> `chown` enables hard links from `music/` into `data/stream-cache/`, avoiding duplicate disk usage.

## 4. Start the Services

```bash
sudo systemctl enable --now needledrop needledrop-access
curl http://127.0.0.1:4680/health        # {"ok":true,"tracks":...}
```

Logs: `journalctl -u needledrop -u needledrop-access -f`

## 5. Put It Online

### Option A: Direct Caddy HTTPS + HTTP/3 (Fastest)

If your server has a public IP and ports `80/tcp`, `443/tcp`, and `443/udp` open, direct TLS via [Caddy](https://caddyserver.com/) avoids reverse-proxy detouring (measured `0.28 s` to first 256 KB vs `2–5 s` behind free edge proxies) and speaks HTTP/3 natively:

1. Point an **A record** (DNS-only, no proxy) from `music.example.com` to your server's IP.
2. Copy [`deploy/caddy/Caddyfile.example`](../deploy/caddy/Caddyfile.example) to `/etc/caddy/Caddyfile`, replace `music.example.com` with your domain, and reload Caddy (`sudo systemctl reload caddy`). Notice `flush_interval -1` streams audio immediately without proxy buffering.
3. Verify `deploy/sysctl/90-needledrop-net.conf` is installed (`--with-net-tuning` above) and restart Caddy so `quic-go` picks up the 7.5 MB UDP buffers (`sysctl net.ipv4.tcp_congestion_control net.core.rmem_max`).
4. Add `music.example.com` to `hosts` via `sudo -u needledrop node /opt/needledrop/setup.mjs` and restart `needledrop-access`.

### Option B: Cloudflare Tunnel (Zero Open Ports)

1. In Cloudflare Zero Trust → **Networks → Tunnels → Create a tunnel → Cloudflared**, create a tunnel and install its connector on your server.
2. Add a **Public Hostname** (`music.example.com` → `HTTP` → `127.0.0.1:4690`).
3. Add `music.example.com` in `setup.mjs` and run `sudo systemctl restart needledrop-access`.

Every response from `access.mjs` sets `Cache-Control: private` so shared proxies never cache your audio.

### Option C: Tailscale (Private Devices Only)

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
sudo tailscale serve --bg --https=8445 http://127.0.0.1:4690
tailscale serve status        # shows https://<machine>.<tailnet>.ts.net:8445
```

Add `<machine>.<tailnet>.ts.net:8445` to `setup.mjs` and restart `needledrop-access`.

## Updating

```bash
cd needledrop
git pull
sudo ./deploy/install.sh
```

Running apps swap in updated assets automatically on the next page load without interrupting active playback.

## Adding Music Later

Copy new artist/album folders into `/opt/needledrop/music/`, fix ownership, and rebuild:

```bash
sudo chown -R needledrop:needledrop /opt/needledrop/music
sudo -u needledrop npm --prefix /opt/needledrop run build
```

No service restart required — `server.mjs` detects `catalog.json` updates automatically and pre-warms compressed responses in the background.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `403` in browser | Add the hostname (without `https://`) in `setup.mjs`, then `sudo systemctl restart needledrop-access` |
| `No songs yet` | Run `sudo -u needledrop npm --prefix /opt/needledrop run build` and inspect warnings |
| Builder says it *copied* instead of hard-linking | Run `sudo chown -R needledrop:needledrop /opt/needledrop/music` and rebuild |
| HTTP/3 capped around 1–3 MB/s | Install `deploy/sysctl/90-needledrop-net.conf`, run `sudo sysctl --system`, and restart Caddy |
| Services fail to start | Check `journalctl -u needledrop -u needledrop-access -n 50` |
