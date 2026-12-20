import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, errorMessage } from '../lib/api';
import {
  addParentPasskey,
  confirmParentPasskey,
  createParentPasskey,
  signInWithPasskey,
} from '../lib/passkey';
import { formatDate, formatDateTime, formatDuration, formatLifetime, formatMediaSize } from '../lib/format';
import { plural, t } from '../lib/i18n';

interface AuthStatus {
  hasPasskeys: boolean;
  signedIn: boolean;
}

interface VideoLink {
  id: number;
  lifetimeSeconds: number;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  active: boolean;
  url?: string;
}

interface DashboardVideo {
  id: number;
  title: string;
  author: string;
  durationSeconds: number;
  provider: 'youtube' | 'instagram' | 'facebook';
  allowHifi: boolean;
  mediaBytes: number;
  showDescription: boolean;
  showComments: boolean;
  createdAt: number;
  links: VideoLink[];
}

interface ParentDashboard {
  serverNow: number;
  storage: { usedBytes: number; quotaBytes: number };
  passkeys: { createdAt: number; lastUsedAt: number | null; label: string | null }[];
  videos: DashboardVideo[];
}

interface TicketInfo {
  title: string;
  url: string;
  expiresAt: number;
}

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

function Brand() {
  return (
    <span className="wordmark">
      <BrandMark />
      ReelGate
    </span>
  );
}

function CheckIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3 8.2 6.5 11.5 13 4.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

let cachedSetupCode: string | null = null;

function getInitialSetupCode(): string {
  if (cachedSetupCode !== null) return cachedSetupCode;
  const match = /^#setup=(.+)$/.exec(window.location.hash);
  if (!match) {
    cachedSetupCode = '';
    return cachedSetupCode;
  }
  try {
    cachedSetupCode = decodeURIComponent(match[1]);
    window.history.replaceState(null, '', window.location.pathname);
  } catch {
    cachedSetupCode = '';
  }
  return cachedSetupCode;
}

function SetupView({ onDone }: { onDone: () => Promise<void> }) {
  const [setupCode, setSetupCode] = useState(getInitialSetupCode);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!setupCode.trim()) {
      setError(t('parent.setup.codeRequired'));
      return;
    }
    setBusy(true);
    try {
      await createParentPasskey(setupCode.trim());
      await onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="parent-shell">
      <header className="parent-topbar">
        <Brand />
      </header>
      <div className="auth-layout">
        <section className="auth-intro">
          <h1 className="auth-title">{t('parent.auth.title')}</h1>
          <p className="auth-lead">{t('parent.auth.lead')}</p>
          <ul className="auth-steps">
            <li><CheckIcon />{t('parent.auth.step1')}</li>
            <li><CheckIcon />{t('parent.auth.step2')}</li>
            <li><CheckIcon />{t('parent.auth.step3')}</li>
          </ul>
        </section>
        <section className="auth-card">
          <h2>{t('parent.setup.heading')}</h2>
          <p>{t('parent.setup.copy')}</p>
          <form className="auth-form" onSubmit={submit}>
            {error && <p className="notice notice-error" role="alert">{error}</p>}
            <label className="field">
              <span className="field-label">{t('parent.setup.codeLabel')}</span>
              <input
                className="input input-code"
                type="text"
                value={setupCode}
                onChange={(event) => setSetupCode(event.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder={t('parent.setup.codePlaceholder')}
                disabled={busy}
                required
              />
              <span className="field-hint">
                {t('parent.setup.codeHintBefore')} <code>/etc/reelgate/setup-code</code> {t('parent.setup.codeHintAfter')}
              </span>
            </label>
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? t('parent.setup.creating') : t('parent.setup.create')}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}

function LoginView({ onDone }: { onDone: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const signIn = async () => {
    setError(null);
    setBusy(true);
    try {
      await signInWithPasskey();
      await onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="parent-shell">
      <header className="parent-topbar">
        <Brand />
      </header>
      <div className="auth-layout">
        <section className="auth-intro">
          <h1 className="auth-title">{t('parent.login.heading')}</h1>
          <p className="auth-lead">{t('parent.login.lead')}</p>
        </section>
        <section className="auth-card">
          <h2>{t('parent.login.cardHeading')}</h2>
          <p>{t('parent.login.cardCopy')}</p>
          <div className="auth-form">
            {error && <p className="notice notice-error" role="alert">{error}</p>}
            <button className="btn btn-primary" type="button" onClick={signIn} disabled={busy}>
              {busy ? t('parent.login.waiting') : t('parent.login.button')}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

function Ticket({
  info,
  onDismiss,
}: {
  info: TicketInfo;
  onDismiss: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [info.url]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(info.url);
      setCopied(true);
    } catch {
      const input = inputRef.current;
      if (input) {
        input.focus();
        input.select();
        try {
          document.execCommand('copy');
          setCopied(true);
        } catch {
          setCopied(false);
        }
      }
    }
  };

  return (
    <section className="ticket" aria-live="polite">
      <p className="ticket-kicker">{t('parent.ticket.kicker')}</p>
      <h2>{info.title}</h2>
      <div className="ticket-row">
        <input
          ref={inputRef}
          className="ticket-link"
          readOnly
          value={info.url}
          aria-label={t('parent.ticket.copyLabel')}
          onFocus={(event) => event.currentTarget.select()}
        />
        <button className="btn btn-gold" type="button" onClick={copy}>
          {copied ? t('parent.ticket.copied') : t('parent.ticket.copy')}
        </button>
      </div>
      <p className="ticket-note">{t('parent.ticket.note', { date: formatDateTime(info.expiresAt) })}</p>
      <button className="btn btn-small ticket-close" type="button" onClick={onDismiss}>
        {t('parent.ticket.dismiss')}
      </button>
    </section>
  );
}

function VideoCard({
  video,
  busyAction,
  onExtend,
  onRevoke,
  onNewLink,
  onRemoveVideo,
}: {
  video: DashboardVideo;
  busyAction: string | null;
  onExtend: (link: VideoLink) => Promise<void>;
  onRevoke: (link: VideoLink) => Promise<void>;
  onNewLink: (video: DashboardVideo, days: number) => Promise<void>;
  onRemoveVideo: (video: DashboardVideo) => Promise<void>;
}) {
  const [newLinkDays, setNewLinkDays] = useState('7');
  const [localError, setLocalError] = useState<string | null>(null);

  const createAnother = async (event: FormEvent) => {
    event.preventDefault();
    setLocalError(null);
    const days = Number.parseInt(newLinkDays, 10);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      setLocalError(t('parent.card.daysError'));
      return;
    }
    await onNewLink(video, days);
  };

  const meta: string[] = [];
  if (video.author) meta.push(video.author);
  if (video.durationSeconds > 0) meta.push(formatDuration(video.durationSeconds));
  meta.push(t('parent.card.approved', { date: formatDate(video.createdAt) }));

  const providerLabel =
    video.provider === 'instagram'
      ? t('parent.card.providerInstagram')
      : video.provider === 'facebook'
        ? t('parent.card.providerFacebook')
        : t('parent.card.providerYoutube');
  const activeLinkUrl = video.links.find((link) => link.active && link.url)?.url;
  const removeBusy = busyAction === `delete-${video.id}`;

  return (
    <article className="video-card">
      <div className="video-top">
        <div>
          <h3 className="video-title">
            {activeLinkUrl ? (
              <a className="video-title-link" href={activeLinkUrl} target="_blank" rel="noopener noreferrer">
                {video.title}
              </a>
            ) : (
              video.title
            )}
          </h3>
          <p className="video-meta">
            {meta.map((item, index) => (
              <span key={index}>{item}</span>
            ))}
          </p>
        </div>
      </div>

      <div className="flags">
        <span className="chip">{providerLabel}</span>
        <span className="chip">
          {video.allowHifi ? t('parent.card.highQualityOn') : t('parent.card.highQualityOff')}
        </span>
        <span className="chip">
          {video.showDescription ? t('parent.card.descriptionOn') : t('parent.card.descriptionOff')}
        </span>
        <span className="chip">
          {video.showComments ? t('parent.card.commentsOn') : t('parent.card.commentsOff')}
        </span>
        {video.mediaBytes > 0 && (
          <span className="chip">{t('parent.card.storedMedia', { size: formatMediaSize(video.mediaBytes) })}</span>
        )}
      </div>

      <div className="links-block">
        {video.links.map((link) => {
          const state = link.revokedAt !== null ? 'revoked' : link.active ? 'active' : 'expired';
          const statusClass = state === 'active' ? 'status-active' : state === 'expired' ? 'status-expired' : 'status-revoked';
          const statusLabel =
            state === 'active'
              ? t('parent.card.active')
              : state === 'expired'
                ? t('parent.card.expired')
                : t('parent.card.removed');
          const extendBusy = busyAction === `extend-${link.id}`;
          const revokeBusy = busyAction === `revoke-${link.id}`;
          return (
            <div className="link-row" key={link.id}>
              <div className="link-info">
                <span className={`status ${statusClass}`}>{statusLabel}</span>
                <span>
                  {state === 'revoked' ? (
                    t('parent.card.removedAt', { date: formatDateTime(link.revokedAt) })
                  ) : state === 'expired' ? (
                    t('parent.card.expiredAt', { date: formatDateTime(link.expiresAt) })
                  ) : (
                    t('parent.card.until', { date: formatDateTime(link.expiresAt) })
                  )}
                </span>
                <span>{t('parent.card.addsPerExtend', { lifetime: formatLifetime(link.lifetimeSeconds) })}</span>
              </div>
              {state !== 'revoked' && (
                <div className="link-actions">
                  <button
                    className="btn btn-small btn-secondary"
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => void onExtend(link)}
                  >
                    {extendBusy ? t('parent.card.confirming') : t('parent.card.extendBy', { lifetime: formatLifetime(link.lifetimeSeconds) })}
                  </button>
                  <button
                    className="btn btn-small btn-danger"
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => void onRevoke(link)}
                  >
                    {revokeBusy ? t('parent.card.confirming') : t('parent.card.removeLink')}
                  </button>
                </div>
              )}
            </div>
          );
        })}

        <form className="link-new" onSubmit={createAnother}>
          <label className="field">
            <span className="field-label">{t('parent.card.lifetimeLabel')}</span>
            <input
              className="input"
              type="number"
              min={1}
              max={365}
              step={1}
              inputMode="numeric"
              value={newLinkDays}
              onChange={(event) => setNewLinkDays(event.target.value)}
              aria-label={t('parent.card.newLinkAria')}
              disabled={Boolean(busyAction)}
            />
          </label>
          <span className="field-hint" style={{ paddingBottom: 11 }}>{t('parent.card.days')}</span>
          <button
            className="btn btn-small"
            type="submit"
            disabled={Boolean(busyAction)}
          >
            {busyAction === `new-${video.id}` ? t('parent.card.confirming') : t('parent.card.createAnother')}
          </button>
        </form>
        <div className="link-actions" style={{ marginTop: 10 }}>
          <button
            className="btn btn-small btn-danger"
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void onRemoveVideo(video)}
          >
            {removeBusy ? t('parent.card.removingVideo') : t('parent.card.removeVideo')}
          </button>
        </div>
        {localError && <p className="notice notice-error" role="alert" style={{ marginTop: 10 }}>{localError}</p>}
      </div>
    </article>
  );
}

const INSTAGRAM_URL = /(?:^|\/\/)(?:www\.|m\.)?instagram\.com\//i;
const FACEBOOK_URL = /(?:^|\/\/)(?:[a-z0-9-]+\.)?(?:facebook\.com|fb\.watch)\//i;
const PARENT_PREFERENCES_KEY = 'reelgate:parent:form-preferences';

interface ParentFormPreferences {
  expiryDays: string;
  allowHifi: boolean;
  showDescription: boolean;
  showComments: boolean;
  moreSettingsOpen: boolean;
}

const DEFAULT_PARENT_PREFERENCES: ParentFormPreferences = {
  expiryDays: '7',
  allowHifi: false,
  showDescription: false,
  showComments: false,
  moreSettingsOpen: false,
};

function loadParentPreferences(): ParentFormPreferences {
  try {
    const raw = window.localStorage.getItem(PARENT_PREFERENCES_KEY);
    if (!raw) return DEFAULT_PARENT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<ParentFormPreferences> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_PARENT_PREFERENCES;
    const expiryDays =
      typeof parsed.expiryDays === 'string' && /^\d+$/.test(parsed.expiryDays) && Number(parsed.expiryDays) >= 1 && Number(parsed.expiryDays) <= 365
        ? parsed.expiryDays
        : DEFAULT_PARENT_PREFERENCES.expiryDays;
    return {
      expiryDays,
      allowHifi: parsed.allowHifi === true,
      showDescription: parsed.showDescription === true,
      showComments: parsed.showComments === true,
      moreSettingsOpen: parsed.moreSettingsOpen === true,
    };
  } catch {
    return DEFAULT_PARENT_PREFERENCES;
  }
}

function saveParentPreferences(preferences: ParentFormPreferences): void {
  try {
    window.localStorage.setItem(PARENT_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // storage may be unavailable in private modes
  }
}

function DashboardView({
  status,
  refresh,
}: {
  status: AuthStatus;
  refresh: () => Promise<void>;
}) {
  const [dashboard, setDashboard] = useState<ParentDashboard | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accountNotice, setAccountNotice] = useState<string | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [ticket, setTicket] = useState<TicketInfo | null>(null);
  const [url, setUrl] = useState('');
  const [initialPreferences] = useState(loadParentPreferences);
  const [expiryDays, setExpiryDays] = useState(initialPreferences.expiryDays);
  const [allowHifi, setAllowHifi] = useState(initialPreferences.allowHifi);
  const [showDescription, setShowDescription] = useState(initialPreferences.showDescription);
  const [showComments, setShowComments] = useState(initialPreferences.showComments);
  const [moreSettingsOpen, setMoreSettingsOpen] = useState(initialPreferences.moreSettingsOpen);
  const [formError, setFormError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const trimmedUrl = url.trim();
  const isInstagramUrl = INSTAGRAM_URL.test(trimmedUrl);
  const isFacebookUrl = FACEBOOK_URL.test(trimmedUrl);
  const isStoredMediaUrl = isInstagramUrl || isFacebookUrl;

  useEffect(() => {
    saveParentPreferences({
      expiryDays,
      allowHifi,
      showDescription,
      showComments,
      moreSettingsOpen,
    });
  }, [expiryDays, allowHifi, showDescription, showComments, moreSettingsOpen]);

  const loadDashboard = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await api<ParentDashboard>('/api/parent/dashboard');
      setDashboard(data);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    if (status.signedIn) void loadDashboard();
  }, [status.signedIn, loadDashboard]);

  const refreshAll = async () => {
    await refresh();
    await loadDashboard();
  };

  const approve = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const days = Number.parseInt(expiryDays, 10);
    if (!url.trim()) {
      setFormError(t('parent.dash.urlRequired'));
      return;
    }
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      setFormError(t('parent.dash.daysError'));
      return;
    }
    setBusy('approve');
    try {
      await confirmParentPasskey();
      const created = await api<{
        video: { title: string };
        grant: { expiresAt: number };
        link: { url: string };
      }>('/api/parent/videos', {
        method: 'POST',
        body: {
          url: url.trim(),
          expiryDays: days,
          allowHifi: isStoredMediaUrl ? false : allowHifi,
          showDescription,
          showComments: isStoredMediaUrl ? false : showComments,
        },
      });
      setTicket({ title: created.video.title, url: created.link.url, expiresAt: created.grant.expiresAt });
      setUrl('');
      await loadDashboard();
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const extendLink = async (link: VideoLink) => {
    setActionError(null);
    setBusyAction(`extend-${link.id}`);
    try {
      await confirmParentPasskey();
      await api(`/api/parent/grants/${link.id}/extend`, { method: 'POST' });
      await loadDashboard();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const revokeLink = async (link: VideoLink) => {
    setActionError(null);
    setBusyAction(`revoke-${link.id}`);
    try {
      await confirmParentPasskey();
      await api(`/api/parent/grants/${link.id}/revoke`, { method: 'POST' });
      await loadDashboard();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const createLink = async (video: DashboardVideo, days: number) => {
    setActionError(null);
    setBusyAction(`new-${video.id}`);
    try {
      await confirmParentPasskey();
      const created = await api<{
        grant: { expiresAt: number };
        link: { url: string };
      }>(`/api/parent/videos/${video.id}/links`, {
        method: 'POST',
        body: { expiryDays: days },
      });
      setTicket({ title: video.title, url: created.link.url, expiresAt: created.grant.expiresAt });
      await loadDashboard();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const removeVideo = async (video: DashboardVideo) => {
    setActionError(null);
    setBusyAction(`delete-${video.id}`);
    try {
      await confirmParentPasskey();
      await api(`/api/parent/videos/${video.id}`, { method: 'DELETE' });
      await loadDashboard();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const addPasskey = async () => {
    setAccountNotice(null);
    setAccountError(null);
    setBusy('add-passkey');
    try {
      await addParentPasskey();
      setAccountNotice(t('parent.dash.passkeyAdded'));
      await loadDashboard();
    } catch (err) {
      setAccountError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const signOut = async () => {
    setBusy('signout');
    try {
      await api('/api/auth/logout', { method: 'POST' });
      await refresh();
    } catch (err) {
      setAccountError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const passkeySummary = useMemo(() => {
    const count = dashboard?.passkeys.length ?? 0;
    return plural(count, {
      one: t('parent.dash.passkeySummaryOne'),
      few: t('parent.dash.passkeySummaryFew'),
      many: t('parent.dash.passkeySummaryMany'),
    });
  }, [dashboard]);

  const videoCount = dashboard?.videos.length ?? 0;
  const videoCountLabel = plural(videoCount, {
    one: t('parent.dash.videoCountOne'),
    few: t('parent.dash.videoCountFew'),
    many: t('parent.dash.videoCountMany'),
  });

  return (
    <div className="parent-shell">
      <header className="parent-topbar">
        <Brand />
        <div className="parent-top-actions">
          <button
            className="btn btn-ghost btn-small"
            type="button"
            onClick={() => void addPasskey()}
            disabled={Boolean(busy)}
          >
            {busy === 'add-passkey' ? t('parent.dash.addPasskeyWaiting') : t('parent.dash.addPasskey')}
          </button>
          <button
            className="btn btn-ghost btn-small"
            type="button"
            onClick={() => void signOut()}
            disabled={Boolean(busy)}
          >
            {busy === 'signout' ? t('parent.dash.signingOut') : t('parent.dash.signOut')}
          </button>
        </div>
      </header>

      <div className="dashboard-heading">
        <h1>{t('parent.dash.heading')}</h1>
        <p>{t('parent.dash.lead')}</p>
      </div>

      {accountNotice && <p className="notice notice-success" style={{ marginBottom: 18 }}>{accountNotice}</p>}
      {accountError && <p className="notice notice-error" style={{ marginBottom: 18 }} role="alert">{accountError}</p>}
      {ticket && <Ticket info={ticket} onDismiss={() => setTicket(null)} />}

      <div className="dashboard-stack">
        <div>
          <form className="panel approve-panel" onSubmit={approve}>
            <h2 className="panel-heading">{t('parent.dash.approveHeading')}</h2>
            <p className="panel-sub">{t('parent.dash.approveSub')}</p>

            <div className="new-clip-row">
              <label className="field">
                <span className="field-label">{t('parent.dash.videoLink')}</span>
                <input
                  className="input"
                  type="url"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder={t('parent.dash.videoPlaceholder')}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={Boolean(busy)}
                  required
                />
              </label>
              <button className="btn btn-primary" type="submit" disabled={Boolean(busy)}>
                {busy === 'approve' ? t('parent.dash.approving') : t('parent.dash.approveButton')}
              </button>
            </div>
            {isInstagramUrl && <p className="field-hint" style={{ marginTop: 8 }}>{t('parent.dash.instagramNote')}</p>}
            {isFacebookUrl && <p className="field-hint" style={{ marginTop: 8 }}>{t('parent.dash.facebookNote')}</p>}

            <details
              className="more-settings"
              open={moreSettingsOpen}
              onToggle={(event) => setMoreSettingsOpen(event.currentTarget.open)}
            >
              <summary>{t('parent.dash.moreSettings')}</summary>
              <div className="more-settings-body">
                <div>
                  <label className="field">
                    <span className="field-label">{t('parent.dash.linkLifetime')}</span>
                    <input
                      className="input"
                      type="number"
                      min={1}
                      max={365}
                      step={1}
                      inputMode="numeric"
                      value={expiryDays}
                      onChange={(event) => setExpiryDays(event.target.value)}
                      disabled={Boolean(busy)}
                      aria-describedby="expiry-hint"
                    />
                  </label>
                  <p id="expiry-hint" className="field-hint" style={{ marginTop: 6 }}>{t('parent.dash.expiryHint')}</p>
                </div>

                <div className="checks">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={allowHifi && !isStoredMediaUrl}
                      onChange={(event) => setAllowHifi(event.target.checked)}
                      disabled={Boolean(busy) || isStoredMediaUrl}
                    />
                    <span className="check-text">
                      <span className="check-title">{t('parent.dash.highQuality')}</span>
                      <span className="check-hint">{t('parent.dash.highQualityHint')}</span>
                    </span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={showDescription}
                      onChange={(event) => setShowDescription(event.target.checked)}
                      disabled={Boolean(busy)}
                    />
                    <span className="check-text">
                      <span className="check-title">{t('parent.dash.showDescription')}</span>
                      <span className="check-hint">{t('parent.dash.showDescriptionHint')}</span>
                    </span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={showComments && !isStoredMediaUrl}
                      onChange={(event) => setShowComments(event.target.checked)}
                      disabled={Boolean(busy) || isStoredMediaUrl}
                    />
                    <span className="check-text">
                      <span className="check-title">{t('parent.dash.showComments')}</span>
                      <span className="check-hint">{t('parent.dash.showCommentsHint')}</span>
                    </span>
                  </label>
                </div>
              </div>
            </details>

            {formError && <p className="notice notice-error" role="alert" style={{ marginTop: 14 }}>{formError}</p>}
          </form>
          <p className="account-note">
            {passkeySummary}. {t('parent.dash.accountNote')}
            {dashboard && (
              <>
                {' '}
                {t('parent.dash.storageNote', {
                  used: formatMediaSize(dashboard.storage.usedBytes),
                  quota: formatMediaSize(dashboard.storage.quotaBytes),
                })}
              </>
            )}
          </p>
        </div>

        <section aria-label={t('parent.dash.listHeading')}>
          {actionError && <p className="notice notice-error" role="alert" style={{ marginBottom: 14 }}>{actionError}</p>}
          {loadError && (
            <div className="notice notice-error" role="alert" style={{ marginBottom: 14 }}>
              {loadError}{' '}
              <button className="link-button" type="button" onClick={() => void loadDashboard()}>
                {t('parent.dash.retry')}
              </button>
            </div>
          )}
          {!dashboard && !loadError && <p className="notice notice-info">{t('parent.dash.loading')}</p>}
          {dashboard && (
            <>
              <div className="list-head">
                <h2>{t('parent.dash.listHeading')}</h2>
                <span className="list-count">{videoCountLabel}</span>
              </div>
              {dashboard.videos.length === 0 ? (
                <div className="empty-state">
                  <h2>{t('parent.dash.emptyHeading')}</h2>
                  <p>{t('parent.dash.emptyCopy')}</p>
                </div>
              ) : (
                <div className="screening-list">
                  {dashboard.videos.map((video) => (
                    <VideoCard
                      key={video.id}
                      video={video}
                      busyAction={busyAction}
                      onExtend={extendLink}
                      onRevoke={revokeLink}
                      onNewLink={createLink}
                      onRemoveVideo={removeVideo}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

export function ParentApp() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    document.title = t('parent.pageTitle');
  }, []);

  const refreshStatus = useCallback(async () => {
    setLoadError(null);
    try {
      const next = await api<AuthStatus>('/api/auth/status');
      setStatus(next);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  if (!status) {
    return (
      <div className="parent-shell">
        <header className="parent-topbar"><Brand /></header>
        {loadError ? (
          <div className="notice notice-error" role="alert">
            {loadError}{' '}
            <button className="link-button" type="button" onClick={() => void refreshStatus()}>
              {t('parent.dash.retry')}
            </button>
          </div>
        ) : (
          <p className="notice notice-info">ReelGate…</p>
        )}
      </div>
    );
  }

  if (!status.hasPasskeys) {
    return <SetupView onDone={refreshStatus} />;
  }

  if (!status.signedIn) {
    return <LoginView onDone={refreshStatus} />;
  }

  return <DashboardView status={status} refresh={refreshStatus} />;
}
