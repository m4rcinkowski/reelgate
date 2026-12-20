import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export interface CredentialRow {
  id: string;
  public_key: string;
  counter: number;
  transports: string | null;
  device_type: string | null;
  backed_up: number | null;
  label: string | null;
  created_at: number;
  last_used_at: number | null;
}

export interface ParentSessionRow {
  id_hash: string;
  credential_id: string;
  created_at: number;
  expires_at: number;
  elevated_until: number;
}

export interface ChallengeRow {
  id_hash: string;
  kind: string;
  challenge: string;
  session_hash: string | null;
  expires_at: number;
}

export interface VideoRow {
  id: number;
  source_id: string;
  provider: string;
  title: string;
  description: string;
  author: string;
  duration_seconds: number;
  allow_hifi: number;
  media_path: string | null;
  media_bytes: number;
  media_mime: string | null;
  show_description: number;
  show_comments: number;
  created_at: number;
  updated_at: number;
}

export interface GrantRow {
  id: number;
  video_id: number;
  token_hash: string;
  token_encrypted: string | null;
  lifetime_seconds: number;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
  last_used_at: number | null;
}

export interface ViewerRow {
  id_hash: string;
  created_at: number;
  expires_at: number;
}

export interface WatchSessionRow {
  id: number;
  viewer_hash: string;
  grant_id: number;
  session_key_hash: string;
  created_at: number;
  expires_at: number;
}

export interface WatchContextRow {
  session_id: number;
  session_key_hash: string;
  viewer_hash: string;
  session_created_at: number;
  session_expires_at: number;
  grant_id: number;
  video_id: number;
  grant_lifetime_seconds: number;
  grant_expires_at: number;
  grant_revoked_at: number | null;
  title: string;
  description: string;
  author: string;
  duration_seconds: number;
  allow_hifi: number;
  show_description: number;
  show_comments: number;
  source_id: string;
  provider: string;
  media_path: string | null;
  media_mime: string | null;
  media_bytes: number;
}

export interface PlaybackTrackRow {
  id: number;
  session_id: number;
  track_hash: string;
  kind: string;
  format: string;
  upstream_url: string;
  itag: number;
  mime: string;
  expires_at: number;
  created_at: number;
}

export interface CommentCacheRow {
  youtube_id: string;
  payload: string;
  fetched_at: number;
  expires_at: number;
}

export class Db {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private hasColumn(table: string, column: string): boolean {
    const columns = this.all<{ name: string }>(`PRAGMA table_info(${table})`);
    return columns.some((entry) => entry.name === column);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    if (!this.hasColumn(table, column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
    }
  }

  private migrate(): void {
    // Older builds stored Companion-specific track rows. Discard them; active
    // watch pages fetch a fresh manifest and recreate their tracks.
    if (this.hasColumn('playback_tracks', 'companion_path') && !this.hasColumn('playback_tracks', 'upstream_url')) {
      this.db.exec('DROP TABLE playback_tracks;');
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS credentials (
        id TEXT PRIMARY KEY,
        public_key TEXT NOT NULL,
        counter INTEGER NOT NULL DEFAULT 0,
        transports TEXT,
        device_type TEXT,
        backed_up INTEGER,
        label TEXT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS parent_sessions (
        id_hash TEXT PRIMARY KEY,
        credential_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        elevated_until INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS webauthn_challenges (
        id_hash TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        challenge TEXT NOT NULL,
        session_hash TEXT,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS videos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_id TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'youtube',
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        author TEXT NOT NULL DEFAULT '',
        duration_seconds INTEGER NOT NULL DEFAULT 0,
        allow_hifi INTEGER NOT NULL DEFAULT 0,
        media_path TEXT,
        media_bytes INTEGER NOT NULL DEFAULT 0,
        media_mime TEXT,
        show_description INTEGER NOT NULL DEFAULT 0,
        show_comments INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS grants (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        token_encrypted TEXT,
        lifetime_seconds INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        last_used_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_grants_video ON grants(video_id);
      CREATE INDEX IF NOT EXISTS idx_grants_token_hash ON grants(token_hash);

      CREATE TABLE IF NOT EXISTS viewers (
        id_hash TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS watch_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        viewer_hash TEXT NOT NULL REFERENCES viewers(id_hash) ON DELETE CASCADE,
        grant_id INTEGER NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
        session_key_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_watch_sessions_grant ON watch_sessions(grant_id);
      CREATE INDEX IF NOT EXISTS idx_watch_sessions_viewer ON watch_sessions(viewer_hash);

      CREATE TABLE IF NOT EXISTS playback_tracks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL REFERENCES watch_sessions(id) ON DELETE CASCADE,
        track_hash TEXT NOT NULL,
        kind TEXT NOT NULL,
        format TEXT NOT NULL,
        upstream_url TEXT NOT NULL,
        itag INTEGER NOT NULL DEFAULT 0,
        mime TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(session_id, track_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_playback_tracks_session ON playback_tracks(session_id);

      CREATE TABLE IF NOT EXISTS comments_cache (
        youtube_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        fetched_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);

    if (this.hasColumn('videos', 'youtube_id') && !this.hasColumn('videos', 'source_id')) {
      this.db.exec('ALTER TABLE videos RENAME COLUMN youtube_id TO source_id;');
    }
    this.ensureColumn('videos', 'provider', "TEXT NOT NULL DEFAULT 'youtube'");
    this.ensureColumn('videos', 'allow_hifi', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('videos', 'media_path', 'TEXT');
    this.ensureColumn('videos', 'media_bytes', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('videos', 'media_mime', 'TEXT');
    this.ensureColumn('grants', 'token_encrypted', 'TEXT');
  }

  get<T>(sql: string, ...params: (string | number | null | Uint8Array)[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: (string | number | null | Uint8Array)[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  run(sql: string, ...params: (string | number | null | Uint8Array)[]): { changes: number; lastInsertRowid: number } {
    const result = this.db.prepare(sql).run(...params) as { changes: number | bigint; lastInsertRowid: number | bigint };
    return {
      changes: Number(result.changes),
      lastInsertRowid: Number(result.lastInsertRowid),
    };
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failures
      }
      throw err;
    }
  }

  cleanup(now = Date.now()): void {
    this.run('DELETE FROM webauthn_challenges WHERE expires_at <= ?', now);
    this.run('DELETE FROM parent_sessions WHERE expires_at <= ?', now);
    this.run(
      `DELETE FROM playback_tracks WHERE session_id IN (
         SELECT ws.id FROM watch_sessions ws
         JOIN grants g ON g.id = ws.grant_id
         WHERE g.revoked_at IS NOT NULL OR g.expires_at <= ?
       )`,
      now,
    );
    this.run('DELETE FROM watch_sessions WHERE expires_at <= ?', now);
    this.run('DELETE FROM viewers WHERE expires_at <= ?', now);
    this.run('DELETE FROM comments_cache WHERE expires_at <= ?', now);
  }

  close(): void {
    this.db.close();
  }
}
