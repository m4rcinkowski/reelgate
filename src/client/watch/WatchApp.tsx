import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errorMessage } from '../lib/api';
import { confirmParentPasskey } from '../lib/passkey';
import { formatDateTime, formatDuration, formatLifetime } from '../lib/format';
import { t } from '../lib/i18n';
import { Player } from './Player';

interface WatchState {
  video: {
    title: string;
    author: string;
    durationSeconds: number;
    description: string | null;
    showComments: boolean;
    provider: 'youtube' | 'instagram' | 'facebook';
  };
  grant: {
    expiresAt: number;
    lifetimeSeconds: number;
  };
  sessionKey: string;
  provider: 'youtube' | 'instagram' | 'facebook';
  allowHifi: boolean;
  isParent: boolean;
  manifestUrl: string;
  progressiveUrl: string;
}

interface WatchComment {
  author: string;
  text: string;
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; state: WatchState };

function BrandMark() {
  return (
    <span className="wordmark-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <rect x="3" y="5" width="18" height="14" rx="3" fill="currentColor" />
        <path d="M10 9.2v5.6l4.7-2.8L10 9.2Z" fill="#102a25" />
      </svg>
    </span>
  );
}

function WatchHeader() {
  return (
    <header className="watch-top">
      <span className="wordmark">
        <BrandMark />
        ReelGate
      </span>
      <p className="watch-tag">{t('watch.tag')}</p>
    </header>
  );
}

function StateMark() {
  return (
    <span className="watch-state-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="5" width="18" height="14" rx="3" />
        <path d="M10 9.2v5.6l4.7-2.8L10 9.2Z" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}

function readSessionKey(): string | null {
  try {
    return window.sessionStorage.getItem('reelgate:sessionKey');
  } catch {
    return null;
  }
}

function saveSessionKey(key: string): void {
  try {
    window.sessionStorage.setItem('reelgate:sessionKey', key);
  } catch {
    // storage may be unavailable in private modes
  }
}

function clearSessionKey(): void {
  try {
    window.sessionStorage.removeItem('reelgate:sessionKey');
  } catch {
    // ignore
  }
}

function isUnavailableError(err: unknown): boolean {
  return err instanceof ApiError && [401, 404, 410].includes(err.status);
}

export function WatchApp() {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [removedByParent, setRemovedByParent] = useState(false);
  const [commentsStatus, setCommentsStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle');
  const [comments, setComments] = useState<WatchComment[]>([]);
  const [commentsUnavailable, setCommentsUnavailable] = useState(false);
  const [footerBusy, setFooterBusy] = useState<string | null>(null);
  const [footerMessage, setFooterMessage] = useState<string | null>(null);
  const [footerError, setFooterError] = useState<string | null>(null);

  const boot = useCallback(async () => {
    setPhase({ kind: 'loading' });
    setRemovedByParent(false);
    const rawHash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
    const token = rawHash.trim() ? rawHash.trim() : null;
    if (token) {
      try {
        const state = await api<WatchState>('/api/watch/redeem', {
          method: 'POST',
          body: { token },
        });
        saveSessionKey(state.sessionKey);
        setPhase({ kind: 'ready', state });
      } catch (err) {
        if (isUnavailableError(err)) {
          clearSessionKey();
          setPhase({ kind: 'unavailable' });
        } else {
          setPhase({ kind: 'error', message: errorMessage(err) });
        }
      }
      return;
    }

    const saved = readSessionKey();
    if (saved) {
      try {
        const state = await api<WatchState>(`/api/watch/state?key=${encodeURIComponent(saved)}`);
        setPhase({ kind: 'ready', state });
      } catch (err) {
        if (isUnavailableError(err)) {
          clearSessionKey();
          setPhase({ kind: 'unavailable' });
        } else {
          setPhase({ kind: 'error', message: errorMessage(err) });
        }
      }
      return;
    }

    setPhase({ kind: 'unavailable' });
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  const sessionKey = phase.kind === 'ready' ? phase.state.sessionKey : null;
  const videoTitle = phase.kind === 'ready' ? phase.state.video.title : null;

  useEffect(() => {
    document.title = videoTitle ? `ReelGate · ${videoTitle}` : 'ReelGate';
  }, [videoTitle]);

  useEffect(() => {
    if (phase.kind === 'loading') document.title = 'ReelGate';
  }, [phase.kind]);

  useEffect(() => {
    setCommentsStatus('idle');
    setComments([]);
    setCommentsUnavailable(false);
    setFooterMessage(null);
    setFooterError(null);
    setFooterBusy(null);
  }, [sessionKey]);

  useEffect(() => {
    if (!sessionKey) return;
    let cancelled = false;
    const poll = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const next = await api<WatchState>(`/api/watch/state?key=${encodeURIComponent(sessionKey)}`);
        if (!cancelled) {
          setRemovedByParent(false);
          setPhase({ kind: 'ready', state: next });
        }
      } catch (err) {
        if (!cancelled && isUnavailableError(err)) {
          clearSessionKey();
          setPhase({ kind: 'unavailable' });
        }
      }
    };
    const interval = window.setInterval(() => void poll(), 15_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [sessionKey]);

  const loadComments = async () => {
    if (!sessionKey || commentsStatus === 'loading') return;
    setCommentsStatus('loading');
    try {
      const data = await api<{ comments: WatchComment[]; unavailable?: boolean }>(
        `/api/watch/comments?key=${encodeURIComponent(sessionKey)}`,
      );
      if (data.unavailable) {
        setComments([]);
        setCommentsUnavailable(true);
        setCommentsStatus('error');
        return;
      }
      setComments(Array.isArray(data.comments) ? data.comments : []);
      setCommentsUnavailable(false);
      setCommentsStatus('loaded');
    } catch {
      setComments([]);
      setCommentsUnavailable(true);
      setCommentsStatus('error');
    }
  };

  const extendLink = async () => {
    if (!sessionKey) return;
    setFooterMessage(null);
    setFooterError(null);
    setFooterBusy('extend');
    try {
      await confirmParentPasskey();
      const result = await api<{ expiresAt: number }>('/api/watch/extend', {
        method: 'POST',
        body: { sessionKey },
      });
      setPhase((current) => {
        if (current.kind !== 'ready') return current;
        return {
          ...current,
          state: {
            ...current.state,
            grant: { ...current.state.grant, expiresAt: result.expiresAt },
          },
        };
      });
      setFooterMessage(t('watch.extendedUntil', { date: formatDateTime(result.expiresAt) }));
    } catch (err) {
      setFooterError(errorMessage(err));
    } finally {
      setFooterBusy(null);
    }
  };

  const removeLink = async () => {
    if (!sessionKey) return;
    setFooterMessage(null);
    setFooterError(null);
    setFooterBusy('remove');
    try {
      await confirmParentPasskey();
      await api('/api/watch/revoke', {
        method: 'POST',
        body: { sessionKey },
      });
      clearSessionKey();
      setRemovedByParent(true);
      setPhase({ kind: 'unavailable' });
    } catch (err) {
      setFooterError(errorMessage(err));
    } finally {
      setFooterBusy(null);
    }
  };

  if (phase.kind === 'loading') {
    return (
      <div className="watch-shell">
        <WatchHeader />
        <main className="watch-main">
          <section className="watch-state" aria-live="polite">
            <StateMark />
            <h1>{t('watch.opening')}</h1>
            <div className="loading-dots" aria-hidden="true"><span /><span /><span /></div>
          </section>
        </main>
      </div>
    );
  }

  if (phase.kind === 'unavailable') {
    return (
      <div className="watch-shell">
        <WatchHeader />
        <main className="watch-main">
          <section className="watch-state">
            <StateMark />
            <h1>{removedByParent ? t('watch.removedHeading') : t('watch.inactiveHeading')}</h1>
            <p>{removedByParent ? t('watch.removedCopy') : t('watch.inactiveCopy')}</p>
          </section>
        </main>
      </div>
    );
  }

  if (phase.kind === 'error') {
    return (
      <div className="watch-shell">
        <WatchHeader />
        <main className="watch-main">
          <section className="watch-state" role="alert">
            <StateMark />
            <h1>{t('watch.errorHeading')}</h1>
            <p>{phase.message}</p>
            <button className="btn btn-gold" type="button" onClick={() => void boot()}>
              {t('watch.tryAgain')}
            </button>
          </section>
        </main>
      </div>
    );
  }

  const { state } = phase;
  const { video, grant } = state;

  return (
    <div className="watch-shell">
      <WatchHeader />
      <main className="watch-main">
        <article className="screening">
          <Player
            manifestUrl={state.manifestUrl}
            progressiveUrl={state.progressiveUrl}
            allowHifi={state.allowHifi}
            fileOnly={state.provider !== 'youtube'}
          />

          <div className="watch-info">
            <h1 className="watch-title">{video.title}</h1>
            <p className="watch-meta">
              {video.author && <span>{video.author}</span>}
              {video.durationSeconds > 0 && <span>{formatDuration(video.durationSeconds)}</span>}
            </p>

            {video.description !== null && video.description.trim().length > 0 && (
              <section className="description-box" aria-label="Description">
                <p className="description-text">{video.description}</p>
              </section>
            )}

            {video.showComments && (
              <section className="comments-box" aria-label={t('watch.commentsHeading')}>
                <h2>{t('watch.commentsHeading')}</h2>
                {commentsStatus === 'idle' && (
                  <button className="btn comments-btn" type="button" onClick={() => void loadComments()}>
                    {t('watch.showComments')}
                  </button>
                )}
                {commentsStatus === 'loading' && (
                  <p className="notice notice-info" style={{ background: 'transparent', color: 'var(--cream-muted)', borderColor: 'var(--cream-line)' }}>
                    {t('watch.loadingComments')}
                  </p>
                )}
                {commentsStatus === 'error' && (
                  <p role="status" style={{ color: 'var(--cream-muted)' }}>
                    {commentsUnavailable ? t('watch.commentsUnavailable') : t('watch.commentsFailed')}
                  </p>
                )}
                {commentsStatus === 'loaded' && (
                  comments.length === 0 ? (
                    <p role="status" style={{ color: 'var(--cream-muted)' }}>{t('watch.noComments')}</p>
                  ) : (
                    <ol className="comments-list">
                      {comments.map((comment, index) => (
                        <li className="comment" key={`${index}-${comment.author}`}>
                          <span className="comment-author">{comment.author}</span>
                          <p className="comment-text">{comment.text}</p>
                        </li>
                      ))}
                    </ol>
                  )
                )}
              </section>
            )}
          </div>

          {state.isParent && (
            <footer className="parent-footer">
              <p className="parent-footer-label">{t('watch.footerLabel')}</p>
              <div className="parent-footer-actions">
                <button
                  className="footer-btn"
                  type="button"
                  disabled={Boolean(footerBusy)}
                  onClick={() => void extendLink()}
                >
                  {footerBusy === 'extend'
                    ? t('watch.confirming')
                    : t('watch.extendBy', { lifetime: formatLifetime(grant.lifetimeSeconds) })}
                </button>
                <button
                  className="footer-btn footer-btn-danger"
                  type="button"
                  disabled={Boolean(footerBusy)}
                  onClick={() => void removeLink()}
                >
                  {footerBusy === 'remove' ? t('watch.confirming') : t('watch.removeLink')}
                </button>
              </div>
              {footerMessage && <p className="parent-footer-status" role="status">{footerMessage}</p>}
              {footerError && <p className="parent-footer-status is-error" role="alert">{footerError}</p>}
            </footer>
          )}
        </article>
      </main>
    </div>
  );
}
