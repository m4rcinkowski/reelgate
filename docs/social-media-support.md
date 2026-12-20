# Stored social video support — design notes

Status: implemented
Last updated: 2026-12-23

## Goal and constraints

Let a parent paste either a public YouTube link or a public Instagram/Facebook video link into the
same form and receive the same revocable, expiring `/w/#<token>` private link.

The viewer experience stays unchanged:

- one approved video only;
- custom player with custom controls and always-available fullscreen;
- no recommendations, search, navigation, or outbound links;
- the browser never receives YouTube, Instagram, Facebook, CDN, or `googlevideo.com` URLs;
- mobile-friendly;
- optional description and comments, both off by default (comments are YouTube-only);
- passkey-confirmed management actions.

## Why download Instagram/Facebook on approval

- There is no official Meta API that returns a raw video file for arbitrary public Instagram or
  Facebook videos/reels. oEmbed/embed APIs return only embed HTML, and Meta's terms restrict
  extracting or persisting media from them.
- Instagram and Facebook CDN URLs are signed and expire, so live proxying would make multi-day links
  unreliable and would require re-extracting for every playback.
- An official embed iframe breaks the strict-player promise: external requests, social UI, links,
  recommendations, and login prompts.
- Downloading a single public video at approval gives reliable playback for the life of the share
  links. The trade-off is local storage and a slower approval step.

YouTube still uses `yt-dlp` extraction plus a direct `googlevideo.com` range proxy, so all three
providers share the same pinned `yt-dlp` + Deno tooling.

## Provider architecture

| Source | Metadata / playback discovery | Playback |
|---|---|---|
| `youtube` | `yt-dlp --dump-single-json` + server-side format/MP4-WebM probing | DASH manifest + opaque range proxy to `googlevideo.com`, progressive fallback, optional 1440p/2160p WebM hi-fi |
| `instagram` | `yt-dlp` download at approval | Stored local MP4 served through an opaque Range-capable file route with native `<video>` playback |
| `facebook` | `yt-dlp` download at approval | Stored local MP4 served through an opaque Range-capable file route with native `<video>` playback |

No new long-running service is needed. `yt-dlp` is invoked on demand only. Instagram and Facebook
comments are not supported.

## URL parsing and validation

`src/server/stored-media.ts` contains the shared import pipeline and URL parsers.

Instagram (`parseInstagramUrl`):

- Accept hosts `instagram.com`, `www.instagram.com`, `m.instagram.com` over HTTP(S).
- Accept public post paths: `/reel/<shortcode>/`, `/reels/<shortcode>/`, `/p/<shortcode>/`,
  `/tv/<shortcode>/`, and optional profile-prefixed forms such as
  `/<username>/reel/<shortcode>/`.
- Shortcodes use `[A-Za-z0-9_-]{5,32}`. Query strings and fragments are discarded and URLs are
  normalized to `https://www.instagram.com/<kind>/<shortcode>/`.

Facebook (`parseFacebookUrl`):

- Accept `facebook.com`, `www.facebook.com`, `m.facebook.com`, `web.facebook.com`, and `fb.watch`
  over HTTP(S), including scheme-less input.
- Accept public video forms such as `/<username>/reel/<id>/`, `/reel/<id>/`, `/reels/<id>/`,
  `/<username>/videos/<id>/`, `/watch/?v=<id>`, `/video.php?v=<id>`, and `/share/<r|v|p>/<token>/`.
- Numeric IDs use `[0-9]{5,30}`; share tokens use `[A-Za-z0-9_-]{5,64}`. Query tracking parameters
  are discarded and URLs are normalized to the matching public form (for example
  `https://www.facebook.com/reel/<id>/` or `https://www.facebook.com/watch/?v=<id>`).
- Reject stories, profiles, groups, login pages, images, and other hosts.

Approval detects YouTube first, then Instagram, then Facebook; otherwise returns a combined
invalid-link error.

## Database changes

No new tables are required for Facebook. `videos` uses provider-generic columns:

- `source_id` — YouTube video ID, Instagram shortcode, Facebook numeric video ID, or share token
- `provider` — `youtube` (default), `instagram`, or `facebook`
- `allow_hifi` — optional high-quality YouTube playback
- `media_path` — relative path under `MEDIA_DIR` (null for YouTube)
- `media_bytes` — stored media size in bytes (0 for YouTube)
- `media_mime` — stored media MIME type (e.g. `video/mp4`, null for YouTube)

`grants` keeps `token_hash` for redemption and adds `token_encrypted` (AES-256-GCM with
`LINK_ENCRYPTION_KEY`) so the signed-in parent dashboard can reopen active links from clip titles.

`watch_sessions`, `viewers`, and parent passkey tables are provider-agnostic. `playback_tracks` and
`comments_cache` remain YouTube-only. Migrations run automatically at gateway startup.

Each approval creates a `videos` row and a first grant. Multiple links for the same approved video
reuse the same stored media file. Approving the same video again currently stores a second file (no
content deduplication); each approval is independent and can be removed separately.

## Approval flow (Instagram and Facebook)

`POST /api/parent/videos`:

1. Parse the body and detect the provider.
2. Require and consume fresh passkey elevation before doing external work.
3. Acquire the process-local stored-media import lock (one import at a time).
4. Reject immediately if current stored media bytes already meet/exceed `MEDIA_QUOTA_MB`.
5. Create a fresh temp directory under `${MEDIA_DIR}/tmp/`.
6. Spawn the pinned `yt-dlp` binary using an argument array (never a shell), with `--no-config`,
   `--no-playlist`, `--no-warnings`, `--no-progress`, `--no-cache-dir`, `--write-info-json`,
   network retry limits, `--max-filesize`, `-f "b[ext=mp4]"`, output template `media.%(ext)s`,
   optional `--js-runtimes deno:<path>`, and `--` before the validated URL.
7. Enforce a wall-clock timeout (`INSTAGRAM_DOWNLOAD_TIMEOUT_MS`, default 75 s, below Cloudflare's
   ~100 s proxy timeout) and output-capture limits.
8. Inspect metadata and files:
   - reject playlists/entries/multi-item posts (`_type === "playlist"`, entries, or
     `playlist_count > 1`) and mismatched IDs (Instagram shortcode, or numeric Facebook IDs);
   - require exactly one downloaded `media.mp4`;
   - enforce `INSTAGRAM_MAX_MB` (default 200 MB) and a non-empty regular file;
   - verify an MP4 container with `avc1`/`avc3` video and `mp4a` audio sample entries; read duration
     from `mvhd` when metadata has no duration;
   - if the file needs DASH merging or uses other codecs, reject clearly instead of installing
     ffmpeg.
9. Build metadata:
   - title from the caption's first non-empty line (sanitized), otherwise the yt-dlp title, or a
     provider-appropriate fallback;
   - description from the full caption (sanitized plain text, links stripped, optional/off by
     default);
   - author from uploader/channel (sanitized);
   - duration from metadata or MP4 `mvhd`.
10. Move the file with `0600` permissions into `${MEDIA_DIR}/<provider>/<random>.mp4` (same
    filesystem as temp), and check `currentUsed + fileSize <= MEDIA_QUOTA_MB`.
11. In a DB transaction insert the `videos` row (`provider = 'instagram' | 'facebook'`,
    `allow_hifi = 0`, `show_comments = 0`) and the first grant; return the same 201 response shape
    as YouTube.
12. On failure, remove temp files; if a post-move error occurs, delete the stored file. The
    elevation was consumed, so retrying asks for the passkey again.

Error codes include `instagram_unavailable`, `instagram_unsupported`, `facebook_unavailable`,
`facebook_unsupported`, `media_too_large`, `storage_full`, and `video_service_unavailable`. Raw
yt-dlp stdout/stderr containing temporary CDN URLs is not sent to the browser or logged verbatim.

Only the single progressive `b[ext=mp4]` path is supported. Cookies/login sessions are not used.

## Playback

Watch state exposes `provider` and `progressiveUrl`; `Player.tsx` switches to direct-file mode for
Instagram and Facebook (`fileOnly`), assigning the opaque URL to `<video src>` with native loading.
It keeps the custom controls, timeline seek, volume, keyboard shortcuts, fullscreen, play overlay,
loading state, `playsInline`, and iOS `webkitEnterFullscreen` fallback. No `dash.js` is used for
stored providers.

For Instagram and Facebook, `GET`/`HEAD /media/:key/progressive.mp4` is handled by
`serveLocalMedia`:

1. viewer cookie + viewer expiry;
2. watch session + session expiry;
3. grant not revoked and not expired;
4. video belongs to that session's grant and provider is not `youtube`;
5. resolved media path stays under `MEDIA_DIR`; file exists and is non-empty.

Response headers: `200`/`206`, `Accept-Ranges: bytes`, `Content-Type` from stored `media_mime`
(default `video/mp4`), `Content-Length`, `Content-Range`, `Cache-Control: no-store`,
`X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: same-origin`. Suffix/open/closed
single byte ranges are supported; malformed or unsatisfiable ranges return `416`.

`/media/:key/manifest.mpd` returns 404 for stored videos, and `/api/watch/comments` is disabled for
them. CSP remains `default-src 'self'`; same-origin media is allowed by `media-src 'self' blob:`.

## Parent and watch UI

- The parent page is a single column: **New clip** form first, then **Added clips** list below.
- One generic **Video link** field accepts YouTube, Instagram, or Facebook URLs.
- Link lifetime, high quality, description, and comments sit behind **More settings**; those
  preferences (and whether the section is open) are remembered in browser `localStorage`.
- Client-side Instagram/Facebook URL detection disables and unchecks **High quality** and **Show
  comments** for stored videos and shows a short note that public videos are stored on approval and
  only single public videos are supported.
- Added cards show a YouTube/Instagram/Facebook provider chip, stored media size, and a
  passkey-confirmed **Remove video** action that deletes the video row, related links/sessions/
  tracks, and the stored media file.
- Clip titles link to an active watch URL when one is available; active link tokens are stored
  encrypted for this purpose.
- All UI text, errors, dates, and lifetimes are localized in English and Polish based on the
  browser's preferred language.

## Storage, quota, and cleanup

- `MEDIA_DIR` defaults to `${DATA_DIR}/media`.
- `INSTAGRAM_MAX_MB` default 200; `MEDIA_QUOTA_MB` default 2048;
  `INSTAGRAM_DOWNLOAD_TIMEOUT_MS` default 75000. The `INSTAGRAM_*` variable names are retained for
  compatibility and apply to both Instagram and Facebook imports.
- Stored filenames are random tokens, never captions, shortcodes, or IDs.
- Temp imports live under `${MEDIA_DIR}/tmp` on the same filesystem as final media for atomic rename.
- Stale temp directories are cleaned at startup and on the periodic cleanup timer (older than
  `max(2 * timeout, 10 minutes)`).
- Remove video deletes the DB row (cascading links/watch sessions/tracks) and the media file.
- The parent dashboard API reports current media usage and quota; the account note shows stored
  media usage.
- DB and media stay under `/var/lib/reelgate`, covered by the gateway unit's
  `ReadWritePaths=/var/lib/reelgate`.

## Deployment

- Pinned `yt-dlp` and Deno binaries are installed at `/opt/reelgate/bin/yt-dlp` and
  `/opt/reelgate/bin/deno` via the checksum-verified `scripts/fetch-ytdlp.sh`; they are not
  auto-updated at runtime.
- No new systemd service is needed. The gateway spawns tools on demand as user `reelgate` under the
  existing unit restrictions (`ProtectSystem=strict`, `NoNewPrivileges`, `PrivateTmp`,
  `ReadWritePaths=/var/lib/reelgate`).
- Media directories must be writable by `reelgate` (`/var/lib/reelgate/media/instagram`,
  `/var/lib/reelgate/media/facebook`, and `/var/lib/reelgate/media/tmp`).
- Cloudflare Tunnel/DNS/unit configuration is unchanged.

## Tests

The Playwright end-to-end suite exercises live YouTube, public Instagram, and public Facebook media:

- approval downloads and stores the video, shows provider/media chips, and exposes the title link;
- comments and high-quality checkboxes are disabled for Instagram and Facebook;
- watch page plays the opaque file URL with native `<video>`, zero external browser requests, no
  comments section;
- `Range` requests return 206 with correct `Content-Range`; manifest route returns 404;
- Remove video deletes the stored file and invalidates the watch link;
- the parent page hides options behind More settings and remembers them in `localStorage`;
- existing YouTube tests, Polish localization, title links, quota/expiry/revocation coverage remain
  green.

## Caveats

1. **Terms/copyright:** downloading public Instagram/Facebook media with an unofficial extractor
   likely conflicts with Meta's terms and may conflict with creator rights. This is a conscious
   trade-off for private family use. Private accounts, stories, highlights, and DRM/login bypass
   are not supported.
2. **Fragility:** Instagram and Facebook change endpoints; pinning and periodically updating yt-dlp
   is required. Anonymous access can be rate-limited or require login.
3. **Comments and hi-fi:** Instagram/Facebook comments and 1440p/2160p mode are not implemented.
4. **Approval latency:** approval is synchronous during download; the 75 s cap stays below
   Cloudflare's proxy timeout. At larger scale, use background imports + polling UI.
5. **Cloudflare Free plan:** stored media served from the LXC still passes through the Cloudflare
   Tunnel/CDN; the same video-policy risk accepted for YouTube applies.
6. **No ffmpeg:** only a single progressive H.264/AAC MP4 is accepted; segmented-only media is
   rejected clearly.
7. **Storage:** no content deduplication across repeated approvals; operators can adjust the quota
   or remove videos to reclaim space.
