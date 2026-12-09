# Deploy on a Linux server

This guide puts Turntable on any Linux machine with systemd: a free cloud VM (Oracle Cloud *Always Free*,
Google Cloud, …), a home server, or a Raspberry Pi. You'll end up with:

- the player and the password gate running as two background services that restart on their own,
- your site on your own domain through Cloudflare Tunnel, or only on your devices through Tailscale,
- **no open ports**: both services listen on `127.0.0.1` and the tunnel connects outwards.

```mermaid
flowchart LR
    phone["Phone / laptop"] -- HTTPS --> edge{{"Cloudflare edge<br/>or Tailscale"}}
    edge -- "outbound tunnel" --> gate["turntable-access<br/>127.0.0.1:4690"]
    gate --> player["turntable<br/>127.0.0.1:4680"]
    player --> files[("/opt/turntable<br/>music · data · config")]
```

## 1. Install Node.js and the app

Node.js 20.11 or newer (22 LTS recommended). On Ubuntu or Debian:

```bash
sudo apt-get update && sudo apt-get install -y ca-certificates curl git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version
```

Get Turntable and install it to `/opt/turntable`:

```bash
git clone https://github.com/iamamrindersohi/turntable-music-player.git
cd turntable-music-player
sudo ./deploy/install.sh
```

The installer creates a `turntable` system user, copies the app to `/opt/turntable`, installs the library
builder's one dependency, and registers two services: `turntable` and `turntable-access`.

## 2. Settings and password

```bash
sudo -u turntable node /opt/turntable/setup.mjs
```

It asks for the site name, a password, the web addresses you'll use (step 5), and whether to make a share link.
Only a salted hash of the password is saved, in `/opt/turntable/config/access.json` (readable only by `turntable`).

## 3. Add your music

Copy your music into `/opt/turntable/music/`, one folder per artist (see the
[naming rules](../README.md#use-your-own-music)). From your computer, for example:

```bash
rsync -av --progress ~/Music/ you@your-server:/tmp/music-upload/
```

then on the server:

```bash
sudo rsync -a /tmp/music-upload/ /opt/turntable/music/ && rm -rf /tmp/music-upload
sudo chown -R turntable:turntable /opt/turntable/music
sudo -u turntable npm --prefix /opt/turntable run build
```

> `chown` matters: Linux only lets the `turntable` user hard-link files it owns. Without it, the builder copies
> each song instead, which works but uses twice the disk space.

## 4. Start it

```bash
sudo systemctl enable --now turntable turntable-access
curl http://127.0.0.1:4680/health        # {"ok":true,"tracks":…}
```

Logs: `journalctl -u turntable -u turntable-access -f`

## 5. Reach it from anywhere

### Option A: your own domain with Cloudflare Tunnel (free)

Your domain needs to use Cloudflare DNS.

1. In the Cloudflare dashboard: **Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared**, name it `turntable`.
2. Follow the install command it shows for your server (it runs `cloudflared service install <token>`).
3. Under **Public hostname**, add `music.example.com` → service **HTTP** → `127.0.0.1:4690`.
4. Add `music.example.com` to the web addresses: `sudo -u turntable node /opt/turntable/setup.mjs`, then
   `sudo systemctl restart turntable-access`.

Every response from Turntable is marked `private`, so Cloudflare passes your music through without storing it.

### Option B: only your own devices with Tailscale (free)

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
sudo tailscale serve --bg --https=8445 http://127.0.0.1:4690
tailscale serve status        # shows https://<machine>.<tailnet>.ts.net:8445
```

Add `<machine>.<tailnet>.ts.net:8445` to the web addresses in `setup.mjs`, and restart `turntable-access`.
Only devices signed in to your tailnet can open it.

### Option C: a temporary link to try it

```bash
cloudflared tunnel --url http://127.0.0.1:4690
```

Set *Allow temporary trycloudflare.com addresses* to yes in `setup.mjs`. The address changes every time
cloudflared restarts, and phones then need to sign in again. Use A or B for everyday listening.

## Updating

```bash
cd turntable-music-player
git pull
sudo ./deploy/install.sh        # keeps config, music and data; restarts and checks health
```

Phones swap in the new version in the background the next time the app is opened.

## Adding music later

Copy the new folders into `/opt/turntable/music/`, `chown` them, then
`sudo -u turntable npm --prefix /opt/turntable run build`. No restart needed.

## Backups

Back up `/opt/turntable/music/` and `/opt/turntable/config/`. Everything in `data/` is rebuilt by `npm run build`.
A simple nightly copy to another machine:

```bash
rsync -a --delete you@your-server:/opt/turntable/music/ /backups/turntable/music/
```

`config/` holds the password hash and the session key: keep that copy private.

## Troubleshooting

| You see | Try |
|---|---|
| `403` in the browser | The address isn't in *web addresses*. Re-run `setup.mjs`, then `sudo systemctl restart turntable-access` |
| "No songs yet" | `sudo -u turntable npm --prefix /opt/turntable run build` and check its warnings |
| Builder says it *copied* songs | `sudo chown -R turntable:turntable /opt/turntable/music`, then build again |
| A song won't play on iPhone | OGG/Opus isn't supported on older Safari. Use MP3, M4A or FLAC |
| Signed out after a while | Sessions last 30 days. Changing the session key or the quick-tunnel address also signs everyone out |
| Services won't start | `journalctl -u turntable -u turntable-access -n 50` |
