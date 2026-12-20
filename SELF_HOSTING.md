# Self-hosting ReelGate

This is a compact from-scratch guide for a small 64-bit Linux host with `systemd`. Paths follow the
examples in `deploy/` and `.env.example`; adjust them if you prefer a different layout.

## 1. Prerequisites

- 64-bit Linux with `systemd`, root/sudo access, Python 3, `openssl`, and `git`.
- A Cloudflare account and a domain you control, managed by Cloudflare.
- Node.js 24, the pinned `yt-dlp` and Deno binaries (fetched by `scripts/fetch-ytdlp.sh`), and
  `cloudflared` from Cloudflare's official releases.
- A parent device that supports passkeys (screen lock, fingerprint, face unlock, or password
  manager).

## 2. Build the app

```bash
git clone <your-reelgate-repo-url> reelgate
cd reelgate
npm ci
npm run typecheck
npm run build
./scripts/fetch-ytdlp.sh
```

This produces `dist/server.mjs`, `dist/public/`, `.runtime/yt-dlp`, and `.runtime/deno`.

## 3. Create the service user and directories

```bash
sudo useradd --system --home-dir /var/lib/reelgate --shell /usr/sbin/nologin reelgate
sudo install -d -o reelgate -g reelgate -m 0750 \
  /var/lib/reelgate \
  /var/lib/reelgate/media \
  /var/lib/reelgate/media/instagram \
  /var/lib/reelgate/media/facebook \
  /var/lib/reelgate/media/tmp
sudo install -d -o root -g reelgate -m 0750 /etc/reelgate
sudo install -d -o root -g root -m 0755 /opt/reelgate/bin /opt/reelgate/app
```

## 4. Install runtimes and build artifacts

Install Node.js 24 and place the binary at `/opt/reelgate/bin/node` (or adjust `ExecStart` in the
unit file). Install `cloudflared` at `/opt/reelgate/bin/cloudflared`.

Then install the app and pinned media tools (root-owned, readable/executable by `reelgate`):

```bash
sudo install -o root -g root -m 0644 dist/server.mjs /opt/reelgate/app/server.mjs
sudo rm -rf /opt/reelgate/app/public
sudo install -d -o root -g root -m 0755 /opt/reelgate/app/public
sudo cp -a dist/public/. /opt/reelgate/app/public/
sudo install -o root -g root -m 0755 .runtime/yt-dlp /opt/reelgate/bin/yt-dlp
sudo install -o root -g root -m 0755 .runtime/deno /opt/reelgate/bin/deno
sudo install -o root -g root -m 0755 /path/to/cloudflared /opt/reelgate/bin/cloudflared
```

## 5. Configuration

Create `/etc/reelgate/reelgate.env` from `.env.example` and fill it in:

```bash
sudo install -o root -g root -m 0600 .env.example /etc/reelgate/reelgate.env
sudo editor /etc/reelgate/reelgate.env
```

Required values to set:

- `PUBLIC_ORIGIN` and `RP_ID` (for example `https://reelgate.example.com` and
  `reelgate.example.com`). WebAuthn passkeys are bound to `RP_ID`, so choose your final hostname
  before registering passkeys; changing it later invalidates existing passkeys.
- `SETUP_CODE` — generate a random value (for example `openssl rand -hex 16`). It becomes inert
  after the first parent passkey is registered.
- `LINK_ENCRYPTION_KEY` — generate with `openssl rand -hex 32` (64 hex characters). Keep it secret
  and out of database backups where possible.

Also create `/etc/reelgate/tunnel.env` for the Cloudflare Tunnel token:

```bash
printf 'TUNNEL_TOKEN=%s\n' '<your-tunnel-token>' | sudo tee /etc/reelgate/tunnel.env >/dev/null
sudo chmod 600 /etc/reelgate/tunnel.env
```

## 6. Cloudflare Tunnel

Create a named Tunnel for your chosen hostname (for example `reelgate.example.com`) and configure
its ingress to point at the local gateway:

```text
reelgate.example.com -> http://127.0.0.1:3000
```

Create a proxied CNAME for the hostname pointing at `<tunnel-id>.cfargotunnel.com` (Cloudflare's
dashboard can create this for you). No router port forwarding or public IP is required. The
gateway binds to `127.0.0.1:3000` by default and should stay unreachable directly from the
internet.

## 7. Install and start systemd units

```bash
sudo cp deploy/reelgate.service /etc/systemd/system/reelgate.service
sudo cp deploy/reelgate-tunnel.service /etc/systemd/system/reelgate-tunnel.service
sudo systemctl daemon-reload
sudo systemctl enable --now reelgate.service reelgate-tunnel.service
```

Check status and logs:

```bash
systemctl status reelgate.service reelgate-tunnel.service --no-pager
journalctl -u reelgate.service -n 50 --no-pager
```

Open the parent page on your device using the setup code from `/etc/reelgate/reelgate.env`
(`${PUBLIC_ORIGIN}/parent#setup=<SETUP_CODE>`), create the first passkey, then add a second passkey
as a backup. Afterwards the setup code no longer works.

## 8. Updating, backups, and storage

- **Update yt-dlp/Deno regularly** (YouTube, Instagram, and Facebook change often): update the pins
  in `scripts/fetch-ytdlp.sh`, run it, copy the binaries to `/opt/reelgate/bin/`, and restart
  `reelgate.service`.
- **Back up** `/var/lib/reelgate/reelgate.db` (SQLite backup command or with the service stopped) and
  `/var/lib/reelgate/media/` as needed for your stored Instagram and Facebook videos. Keep
  `LINK_ENCRYPTION_KEY` and `.env` files out of the same backup where possible.
- **Storage:** approved Instagram and Facebook videos count against `MEDIA_QUOTA_MB` (default
  2048 MB) and are stored under `/var/lib/reelgate/media/instagram/` and
  `/var/lib/reelgate/media/facebook/`. Parents can remove approved videos to free space. Temporary
  imports are cleaned automatically.
- **Security:** keep `/etc/reelgate` root-only, do not commit secrets, keep the service on localhost
  behind Cloudflare Tunnel, and install updates for the OS and dependencies.
