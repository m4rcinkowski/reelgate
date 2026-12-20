# ReelGate

## What ReelGate is

ReelGate is a small private tool for sharing one video at a time with a private link. A parent
pastes a public YouTube, Instagram, or Facebook link, checks that it is the right video, and creates
a private share link. Whoever opens that link sees only the approved video in a simple
fullscreen-ready player — no recommendations, search, navigation, comments from other sites, or
links out to YouTube, Instagram, or Facebook.

Everything is controlled by the parent: link lifetime (default 7 days), whether the description is
shown, whether YouTube comments can be loaded, whether high quality up to 4K is allowed, extending
or removing links, and removing an approved video completely.

## Hosting requirements (plain English)

You do not need a big server or a public IP address.

- **A small always-on Linux machine** — for example a Proxmox LXC container, a small virtual
  machine, an old PC, or a mini PC. It needs a 64-bit Linux with `systemd`. ReelGate currently runs
  in a 512 MB LXC container.
- **Memory:** 512 MB RAM plus swap works for family use. 1 GB RAM is more comfortable, especially
  when preparing a YouTube video or downloading an Instagram or Facebook video.
- **Disk space:** about 1 GB for the operating system, Node, Cloudflare Tunnel, yt-dlp, Deno and the
  app, plus space for approved Instagram and Facebook videos. The default stored-media quota is
  2 GB (about 150–200 MB per video at most), so roughly 4–5 GB free disk is a comfortable total.
  You can remove approved videos from the parent page to free space.
- **Internet connection at home:** a normal broadband connection with decent upload speed. 1080p
  playback needs roughly 5–10 Mbps of upload per viewer; 4K can need 25 Mbps or more. No router port
  forwarding and no public home IP are required.
- **A domain name managed by Cloudflare** and a Cloudflare account. ReelGate uses a Cloudflare
  Tunnel so the home server is only reachable through Cloudflare. The free Cloudflare plan works
  for family-scale use, but see the risks below about video traffic on the free plan.
- **A parent device that supports passkeys** — a phone or computer with screen lock, fingerprint,
  face unlock, or a password manager. Passkeys replace passwords.
- **A little regular maintenance:** the tools that fetch videos from YouTube, Instagram, and
  Facebook need to be updated from time to time when those sites change. Keeping an eye on disk
  space and making backups is also wise.

No YouTube API key, Instagram/Facebook developer account, or social-media login is required.

## Risks in plain English (non-technical)

ReelGate is a self-hosted family tool built on unofficial video access. Please read these before
relying on it.

- **YouTube, Instagram, and Facebook can break it without warning.** These sites do not offer an
  official way to play arbitrary public videos inside a private custom player like this, so ReelGate
  uses community-made tools to fetch them. They change things often; a video that plays today can
  stop working tomorrow until the tools are updated. There is no guarantee of playback.
- **Rules, terms, and copyright.** Automatically fetching videos may conflict with YouTube's,
  Instagram's, or Facebook's terms of service and with creators' rights. Keeping it to private
  family viewing does not automatically make it permitted. Do not use ReelGate to re-share content
  you do not have the right to share.
- **Your home internet address can be rate-limited or blocked.** If YouTube, Instagram, or Facebook
  think the connection is making too many requests, they may temporarily refuse to serve a video or
  ask for a login. Public videos only are supported: private, followers-only, age-restricted, live,
  or members-only content will not work. ReelGate does not use your personal social-media logins,
  which is safer for your accounts.
- **Instagram and Facebook videos are copied to the server.** When you approve a public Instagram
  post/reel or Facebook video/reel, ReelGate downloads that video to the server so it keeps playing
  for the life of the links. Anyone with access to the server or its backups could access those
  files. Removing the video from the parent page deletes the stored file, but old backups may still
  contain it. Only single public videos in a common MP4 format are supported; multi-video posts,
  carousels, and image posts are rejected.
- **Stored videos use disk space.** Instagram and Facebook media share a default 2 GB quota. When it
  fills up, new approvals of those videos are refused until you remove an approved video. YouTube
  videos are not stored; they are passed through while watching.
- **Share links are like spare keys.** Anyone who gets a share link can watch the video until the
  link expires or you remove it. Forwarded links keep working until then. Removing a link stops
  future requests, but video already loaded by a viewer's device cannot be taken back. Active link
  addresses are kept in encrypted form in the database so a signed-in parent can reopen them from
  the clip title; protect parent passkeys and server backups.
- **Losing every parent passkey means losing parent access.** Passkeys live on your devices or in
  your password manager; there is no password reset. Add a second parent passkey (for example on a
  second device or in a password manager). The one-time setup code stops working after the first
  passkey is created. Likewise, if the server disk is lost without a backup, approved videos, links
  and settings are lost.
- **It depends on your home connection.** If the home internet or power goes out, videos stop
  playing. Streaming uses your home upload speed, and 4K uses a lot of bandwidth and data. Cloudflare
  is in the middle of every request; Cloudflare's free plan discourages heavy video streaming, so
  they could ask you to change plans or stop. Performance also depends on how busy the home
  connection and server are.
- **Privacy is good but not absolute.** The viewer's browser talks only to ReelGate (not to YouTube,
  Instagram, or Facebook), and descriptions/comments are cleaned of links and HTML. However, the
  ReelGate server contacts those sites from your home connection (so they see your home IP),
  Cloudflare sees connection metadata, and video hosts obviously know which videos are requested.
  Comment loading shows only a small set of top YouTube comments and is unavailable for Instagram
  and Facebook.
- **Quality and feature limits.** High quality (1440p/2160p) is optional per approved video and only
  works in browsers that support the WebM video format; others fall back to 1080p. Instagram and
  Facebook playback use the best single public MP4 available. Live streams, subtitles/captions,
  playlists and private content are not supported.
- **Self-hosted software needs care.** ReelGate depends on downloaded tools (Node, Cloudflare
  Tunnel, yt-dlp and Deno). They must be kept up to date from trusted sources. Like any small
  self-hosted project, it may contain bugs or security issues; use it for private family content,
  not for sensitive or public broadcasting.
- **This is not legal advice.** If you plan to use ReelGate beyond private family viewing, check
  the rules that apply to you and to your hosting/Cloudflare setup.

## Features

- **Sources:** public single YouTube videos (DASH up to 1080p H.264/AAC, optional 1440p/2160p
  WebM/VP9 hi-fi, progressive fallback), public Instagram reels/posts, and public Facebook videos
  and reels (stored H.264/AAC MP4).
- **Strict child player:** custom controls, always-available fullscreen, keyboard shortcuts, seek,
  volume, play overlay, mobile-friendly 44px touch targets. No recommendations, search, navigation,
  or third-party URLs reach the browser.
- **Parent passkeys:** resident WebAuthn passkeys; every management action (approve, new link,
  extend, remove link, remove video, add passkey) requires a fresh single-use passkey confirmation.
- **Share links:** 256-bit random token in `/w/#<token>`; only a SHA-256 hash is used to redeem
  links. An AES-256-GCM encrypted copy is stored so the signed-in parent dashboard can reopen active
  links from the clip title.
- **Per-video options:** link lifetime, description (plain text, links stripped), YouTube comments
  (on-demand, top 20, sanitized), high quality.
- **Removal:** remove individual links or remove an approved video (deletes its links, sessions and
  stored Instagram or Facebook media file).
- **Currency/language:** automatic Polish UI when the browser prefers Polish, otherwise English.
- **Stored media controls (Instagram and Facebook):** 200 MB per-file cap, configurable total media
  quota, temp cleanup, storage usage shown in the parent dashboard.

## Stack

- **Gateway:** TypeScript/Node 24, Fastify, Zod, `node:sqlite`, SimpleWebAuthn. Bundled to a single
  `dist/server.mjs` with esbuild.
- **Frontend:** React + Vite, local variable fonts, `dash.js` for the custom DASH player, lightweight
  built-in i18n (English/Polish).
- **Media extraction:** `yt-dlp` (pinned standalone binary) with Deno as its JavaScript runtime,
  invoked as a short-lived child process. YouTube formats are proxied range-by-range directly from
  `googlevideo.com`; Instagram and Facebook public videos are downloaded once at approval into
  `/var/lib/reelgate/media/instagram/` or `/var/lib/reelgate/media/facebook/` and served as an
  opaque local file.
- **Public ingress:** Cloudflare named Tunnel (`cloudflared`) in remote-config mode with a proxied
  CNAME for your ReelGate hostname (for example `reelgate.example.com`). No public home IP or
  inbound port is needed.

## Security model

- Parent authentication uses resident WebAuthn passkeys. The first passkey requires the one-time
  setup code stored at `/etc/reelgate/setup-code` on the server.
- Every management action requires a fresh passkey assertion. The elevation is single-use, so a
  shared logged-in browser alone cannot change a link.
- Share links use a 256-bit random token in the URL fragment (`/w/#<token>`). Redemption looks up
  only its SHA-256 hash. Active link tokens are also stored encrypted (`AES-256-GCM` with
  `LINK_ENCRYPTION_KEY`, kept in `/etc/reelgate/reelgate.env`, not in the database) so the
  signed-in parent dashboard can render clip titles as direct links. Only the parent dashboard API
  decrypts them.
- Media URLs are opaque per-session paths. Every manifest, track, file stream, comments and state
  request re-checks the viewer cookie, watch session, and grant expiry/revocation.
- The upstream media proxy only connects to `*.googlevideo.com` over HTTPS (plus an explicit
  `MEDIA_HOST_ALLOWLIST` intended only for local tests). Redirects are re-validated against the same
  allowlist; credentials in URLs are rejected.
- Stored Instagram and Facebook files are only served through session-checked routes with strict
  path resolution under `MEDIA_DIR`. No direct static access exists.
- Revocation and expiry stop future requests; bytes already buffered by a browser cannot be
  recalled. YouTube track URLs that expire or return 403 are re-extracted and retried transparently.
- CSP is `default-src 'self'` with only `blob:` allowed for media/workers. The player page has no
  anchors or images from third parties.
- Descriptions and comments are optional per approval and off by default. Text is sanitized to
  plain text with HTML tags and URLs stripped; comments never include images, avatars, or links.
- High-quality playback (1440p/2160p WebM/VP9) is optional per approval and off by default. When
  enabled and supported by the browser, the player requests the hi-fi DASH manifest; otherwise it
  falls back to H.264/AAC MP4 up to 1080p, then native MP4/progressive playback.

## Local development

For a full server setup from scratch, see [`SELF_HOSTING.md`](SELF_HOSTING.md). For security
reporting, see [`SECURITY.md`](SECURITY.md). Design notes for the stored-media download pipeline
(Instagram and Facebook) are in [`docs/social-media-support.md`](docs/social-media-support.md).

Requirements: Node 24 (for `node:sqlite`), npm, Python 3, and the pinned media tools. Fetch them
with checksum verification:

```bash
npm install
./scripts/fetch-ytdlp.sh
npm run build
npm run typecheck
npm run test:e2e
```

`scripts/fetch-ytdlp.sh` downloads `yt-dlp 2026.12.12` and `Deno 2.9.8` into `.runtime/`.
`npm run test:e2e` runs `scripts/run-e2e.mjs`, which starts the built gateway on
`http://localhost:3100` with a temporary database and runs Playwright with virtual WebAuthn
authenticators. Override binaries with `YTDLP_BIN` / `DENO_BIN` if needed. The tests use live
YouTube, Instagram, and Facebook extraction and media. Coverage:

- first-run passkey setup, sign-out, and passkey sign-in;
- default-off high-quality/description/comments settings and hashed token storage;
- strict single-video playback using `A0MvK-MhrAc`, fullscreen control, seeking past 60 seconds,
  zero external requests from the browser, and a clickable clip title on the parent dashboard;
- manifest opacity, standard 1080p cap, and approval-gated hi-fi (2160p) manifests;
- single-use passkey confirmation, extend-by-lifetime, revocation, and expired-session denial;
- sanitized description and on-demand comments, new link creation, and expiry enforcement;
- mobile layouts without horizontal overflow and 44px touch targets;
- Polish UI selection for a `pl-PL` browser preference;
- public Instagram and Facebook approval/download, opaque Range playback, hidden comments,
  provider/media chips, and Remove video deleting the stored file and invalidating the link.

## Production layout (LXC `reelgate`)

| Path | Purpose |
|---|---|
| `/opt/reelgate/bin/node` | Node 24.24.0 runtime |
| `/opt/reelgate/bin/yt-dlp` | Pinned `yt-dlp 2026.12.12` extractor |
| `/opt/reelgate/bin/deno` | Pinned Deno 2.9.8 JS runtime for yt-dlp |
| `/opt/reelgate/bin/cloudflared` | Cloudflare Tunnel client |
| `/opt/reelgate/app/server.mjs` | Bundled gateway |
| `/opt/reelgate/app/public/` | Built frontend assets |
| `/var/lib/reelgate/reelgate.db*` | SQLite app database |
| `/var/lib/reelgate/media/instagram/` | Downloaded public Instagram MP4 files |
| `/var/lib/reelgate/media/facebook/` | Downloaded public Facebook MP4 files |
| `/var/lib/reelgate/media/tmp/` | Temporary import folders (cleaned automatically) |
| `/etc/reelgate/reelgate.env` | Config/secrets (root-owned, mode 600) |
| `/etc/reelgate/setup-code` | One-time parent setup code |

`/etc/reelgate/reelgate.env` is documented in [`.env.example`](.env.example). It includes:

- `NODE_ENV`, `PORT`, `HOST`, `PUBLIC_ORIGIN`, `RP_ID`, `RP_NAME`, `DATA_DIR`, `STATIC_DIR`,
  `SETUP_CODE`
- `LINK_ENCRYPTION_KEY` — exactly 64 hex characters (32 bytes), e.g. `openssl rand -hex 32`
- `YTDLP_PATH=/opt/reelgate/bin/yt-dlp`, `DENO_PATH=/opt/reelgate/bin/deno`
- optional `MEDIA_DIR` (default `${DATA_DIR}/media`), `INSTAGRAM_MAX_MB` (default 200),
  `MEDIA_QUOTA_MB` (default 2048), `INSTAGRAM_DOWNLOAD_TIMEOUT_MS` (default 75000). The
  `INSTAGRAM_*` names are kept for compatibility and apply to both Instagram and Facebook imports.

Systemd units in `deploy/`:

- `reelgate.service` — gateway on `127.0.0.1:3000`
- `reelgate-tunnel.service` — `cloudflared --no-autoupdate tunnel run` using `TUNNEL_TOKEN`

Both run as the unprivileged system user `reelgate` with `ProtectSystem=strict` and narrow
`ReadWritePaths`. `reelgate.service` spawns `yt-dlp`/`deno` as child processes with fixed arguments,
timeouts and output limits; they run under the same service restrictions (with `HOME` under
`/var/lib/reelgate`).

Useful checks:

```bash
ssh reelgate 'systemctl status reelgate reelgate-tunnel --no-pager'
ssh reelgate 'free -m; ps -eo pid,rss,cmd --sort=-rss | head'
ssh reelgate 'journalctl -u reelgate -n 50 --no-pager'
```

Database migrations run automatically at gateway startup (historical Companion track rows are
discarded; older YouTube-only rows are migrated to the generic `source_id`/`provider` schema).
Back up `/var/lib/reelgate/reelgate.db` (via SQLite backup or with the service stopped) and keep
`LINK_ENCRYPTION_KEY` with your server configuration, not in the same backup if possible.

## Updating yt-dlp

YouTube, Instagram, and Facebook change frequently and yt-dlp breaks when clients/players change, so
expect to update the pinned binaries regularly.

1. Update `YTDLP_VERSION`, `YTDLP_URL`, `YTDLP_SHA256` (and Deno pins if needed) in
   `scripts/fetch-ytdlp.sh`.
2. Run `./scripts/fetch-ytdlp.sh`.
3. Copy `.runtime/yt-dlp` and `.runtime/deno` to `/opt/reelgate/bin/` (root-owned, mode 755).
4. Restart `reelgate.service`; verify YouTube approval/playback/comments plus Instagram and
   Facebook approvals.

## Technical risk notes

- yt-dlp/Deno are external binaries spawned by the gateway as `reelgate`; pin versions, verify
  checksums, keep them root-owned, and update deliberately. Deno executes YouTube-supplied JS inside
  yt-dlp.
- Signed `googlevideo.com` URLs are kept server-side in `playback_tracks` while a watch session is
  active; they expire quickly and are removed with sessions/revocation.
- YouTube extraction and range requests can hit transient upstream 403 rate limits; the gateway
  retries probes and media requests with backoff, refreshes expired/failed track URLs once, and
  falls back between playback modes.
- Instagram and Facebook imports are serialized with a process-local lock, run under a bounded
  timeout below Cloudflare's proxy timeout, and are checked for size, MP4 container, H.264/AAC
  codecs, and storage quota before being stored.

## Cloudflare notes

- Use a domain you control in Cloudflare. Create a named Tunnel and point a proxied CNAME for your
  chosen hostname (for example `reelgate.example.com`) at `<tunnel-id>.cfargotunnel.com`.
- Configure the tunnel ingress as `reelgate.example.com -> http://127.0.0.1:3000` (or match the
  hostname and local port you chose).
- A setup API token only needs **Account · Cloudflare Tunnel: Edit**, **Zone · DNS: Edit**, and
  **Zone · Zone: Read** for your zone. Revoke it when finished.
- Cloudflare's Free plan terms discourage serving video through their CDN. This project is intended
  for low-volume private family use, but the policy risk is accepted as part of the Cloudflare-only
  design. Cloudflare Stream or a paid relay would be the compliant alternative if that ever
  becomes a problem.

## License

ReelGate is free software licensed under the **GNU Affero General Public License, version 3 only**
(AGPL-3.0-only); see [`LICENSE`](LICENSE).

You may use, self-host, modify and share it, including commercially, under the terms of the AGPL.
If you modify ReelGate and let other people use it over a network, you must offer those users the
corresponding source code as required by the license. The software comes with no warranty.

ReelGate is not affiliated with YouTube, Google, Instagram, Meta, or Facebook. It relies on
unofficial media extraction; users are responsible for complying with the terms, laws and content
rights that apply to them.

