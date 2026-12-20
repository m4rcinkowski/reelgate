import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import * as dashjsModule from 'dashjs';
import { formatDuration } from '../lib/format';
import { t } from '../lib/i18n';

const dashjs = ((dashjsModule as unknown as { default?: unknown }).default ?? dashjsModule) as {
  MediaPlayer: () => { create: () => DashPlayer };
};

interface DashPlayer {
  initialize: (view: HTMLVideoElement, source: string, autoPlay?: boolean) => void;
  updateSettings?: (settings: unknown) => void;
  on?: (event: string, listener: (event: unknown) => void) => void;
  off?: (event: string, listener: (event: unknown) => void) => void;
  seek?: (time: number) => void;
  reset?: () => void;
}

export type PlaybackMode = 'mp4' | 'webm' | 'progressive' | 'unsupported';

export interface PlaybackCapabilities {
  mp4: boolean;
  webm: boolean;
  progressive: boolean;
}

interface PlaybackChoice {
  mode: PlaybackMode;
  hifi: boolean;
}

export function detectPlaybackCapabilities(): PlaybackCapabilities {
  const mediaSource = window.MediaSource;
  const mp4 = Boolean(
    mediaSource &&
      mediaSource.isTypeSupported('video/mp4; codecs="avc1.64001F"') &&
      mediaSource.isTypeSupported('audio/mp4; codecs="mp4a.40.2"'),
  );
  const webm = Boolean(
    mediaSource &&
      mediaSource.isTypeSupported('video/webm; codecs="vp9"') &&
      mediaSource.isTypeSupported('audio/webm; codecs="opus"'),
  );
  const probe = document.createElement('video');
  const progressive = Boolean(probe.canPlayType('video/mp4; codecs="avc1.42001E, mp4a.40.2"'));
  return { mp4, webm, progressive };
}

export function detectPlaybackMode(): PlaybackMode {
  const caps = detectPlaybackCapabilities();
  if (caps.mp4) return 'mp4';
  if (caps.webm) return 'webm';
  if (caps.progressive) return 'progressive';
  return 'unsupported';
}

function buildPlaybackChoices(caps: PlaybackCapabilities, allowHifi: boolean, fileOnly: boolean): PlaybackChoice[] {
  if (fileOnly) return [{ mode: 'progressive', hifi: false }];
  const choices: PlaybackChoice[] = [];
  const add = (choice: PlaybackChoice) => {
    if (choice.mode === 'unsupported') return;
    if (choices.some((item) => item.mode === choice.mode && item.hifi === choice.hifi)) return;
    choices.push(choice);
  };
  if (allowHifi && caps.webm) add({ mode: 'webm', hifi: true });
  if (caps.mp4) add({ mode: 'mp4', hifi: false });
  if (caps.webm) add({ mode: 'webm', hifi: false });
  if (caps.progressive) add({ mode: 'progressive', hifi: false });
  return choices;
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5.2v13.6L19 12 8 5.2Z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="5" width="4.2" height="14" rx="1" />
      <rect x="13.8" y="5" width="4.2" height="14" rx="1" />
    </svg>
  );
}

function ReplayIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 12a8 8 0 1 0 2.4-5.7" />
      <path d="M4 4.5V9h4.5" />
    </svg>
  );
}

function VolumeIcon({ muted }: { muted: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z" fill="currentColor" stroke="none" />
      {muted ? (
        <>
          <path d="m15.5 9.5 5 5" />
          <path d="m20.5 9.5-5 5" />
        </>
      ) : (
        <>
          <path d="M15.3 9.2a4 4 0 0 1 0 5.6" />
          <path d="M18 6.8a7.4 7.4 0 0 1 0 10.4" />
        </>
      )}
    </svg>
  );
}

function FullscreenIcon({ active }: { active: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {active ? (
        <>
          <path d="M9 4v5H4" />
          <path d="M15 4v5h5" />
          <path d="M9 20v-5H4" />
          <path d="M15 20v-5h5" />
        </>
      ) : (
        <>
          <path d="M4 9V4h5" />
          <path d="M20 9V4h-5" />
          <path d="M4 15v5h5" />
          <path d="M20 15v5h-5" />
        </>
      )}
    </svg>
  );
}

interface PlayerProps {
  manifestUrl: string;
  progressiveUrl: string;
  allowHifi: boolean;
  fileOnly: boolean;
}

export function Player({ manifestUrl, progressiveUrl, allowHifi, fileOnly }: PlayerProps) {
  const [capabilities] = useState<PlaybackCapabilities>(() => detectPlaybackCapabilities());
  const choices = useMemo(
    () => buildPlaybackChoices(capabilities, allowHifi, fileOnly),
    [capabilities, allowHifi, fileOnly],
  );
  const [choiceIndex, setChoiceIndex] = useState(0);
  const choice = choices[Math.min(choiceIndex, choices.length - 1)] ?? { mode: 'unsupported' as PlaybackMode, hifi: false };
  const mode = choice.mode;
  const frameRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<DashPlayer | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const [playerError, setPlayerError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [ended, setEnded] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    setChoiceIndex(0);
    setPlayerError(null);
  }, [manifestUrl, progressiveUrl, allowHifi, fileOnly]);

  useEffect(() => {
    if (mode === 'unsupported') return;
    const video = videoRef.current;
    if (!video) return;

    setPlayerError(null);
    let player: DashPlayer | null = null;
    let disposed = false;

    const failOrFallback = (event: unknown) => {
      if (disposed) return;
      console.error('[reelgate] playback error', event);
      if (choiceIndex + 1 < choices.length) {
        setChoiceIndex(choiceIndex + 1);
        return;
      }
      setPlayerError(t('player.interrupted'));
    };

    if (mode === 'progressive') {
      video.src = progressiveUrl;
      video.load();
    } else if (mode === 'mp4' || mode === 'webm') {
      try {
        player = dashjs.MediaPlayer().create();
        player.updateSettings?.({
          debug: { logLevel: 0 },
          streaming: { buffer: { fastSwitchEnabled: true } },
        } as never);
        player.on?.('error', failOrFallback);
        player.on?.('playbackError', failOrFallback);
        const source = `${manifestUrl}?mode=${mode}${choice.hifi ? '&hifi=1' : ''}`;
        player.initialize(video, source, false);
      } catch (err) {
        if (choiceIndex + 1 < choices.length) {
          setChoiceIndex(choiceIndex + 1);
        } else {
          console.error('[reelgate] player initialization failed', err);
          setPlayerError(t('player.couldNotStart'));
        }
      }
    }
    playerRef.current = player;

    return () => {
      disposed = true;
      playerRef.current = null;
      if (player) {
        try {
          player.reset?.();
        } catch {
          // ignore cleanup errors
        }
      } else if (mode === 'progressive') {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    };
  }, [mode, choice.hifi, choiceIndex, choices.length, manifestUrl, progressiveUrl]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setFullscreen(Boolean(frameRef.current && document.fullscreenElement === frameRef.current));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || mode === 'unsupported') return;
    if (video.paused || video.ended) {
      if (video.ended) {
        try {
          if (playerRef.current?.seek) playerRef.current.seek(0);
          else video.currentTime = 0;
        } catch {
          video.currentTime = 0;
        }
        setEnded(false);
      }
      video.play().catch((err) => {
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          setPlayerError(t('player.tapPlay'));
        } else if (err instanceof DOMException && err.name === 'AbortError') {
          // play interrupted by pause or source change
        } else {
          console.error('[reelgate] play failed', err);
          setPlayerError(t('player.couldNotStart'));
        }
      });
    } else {
      video.pause();
    }
  }, [mode]);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
  }, []);

  const changeVolume = useCallback((value: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = Math.max(0, Math.min(1, value));
    if (video.volume > 0 && video.muted) video.muted = false;
  }, []);

  const toggleFullscreen = useCallback(() => {
    const frame = frameRef.current;
    if (!frame) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (frame.requestFullscreen) {
      frame.requestFullscreen().catch(() => {
        const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
        video?.webkitEnterFullscreen?.();
      });
    } else {
      const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
      video?.webkitEnterFullscreen?.();
    }
  }, []);

  const seekTo = useCallback((value: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(value)) return;
    const max = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : duration;
    const clamped = Math.max(0, Math.min(max || 0, value));
    if (playerRef.current?.seek) {
      playerRef.current.seek(clamped);
    } else {
      try {
        video.currentTime = clamped;
      } catch {
        // ignore if metadata is not ready
      }
    }
    setCurrentTime(clamped);
  }, [duration]);

  const wakeControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (playing && !waiting) {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 2800);
    }
  }, [playing, waiting]);

  useEffect(() => {
    wakeControls();
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [playing, waiting, wakeControls]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, button, a, [contenteditable="true"]')) return;
      if (event.code === 'Space' || event.key === 'k' || event.key === 'K') {
        event.preventDefault();
        togglePlay();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) - 5);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        seekTo((videoRef.current?.currentTime ?? 0) + 5);
      } else if (event.key === 'm' || event.key === 'M') {
        toggleMute();
      } else if (event.key === 'f' || event.key === 'F') {
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [seekTo, toggleFullscreen, toggleMute, togglePlay]);

  const handleFramePointer = () => {
    wakeControls();
  };

  const progressPercent = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
  const showingOverlay = !playerError && mode !== 'unsupported' && (!started || (!playing && !waiting));

  return (
    <>
      <div
        className="player-frame"
        ref={frameRef}
        onPointerMove={handleFramePointer}
        onPointerDown={handleFramePointer}
        onTouchStart={handleFramePointer}
        onDoubleClick={toggleFullscreen}
      >
        <video
          ref={videoRef}
          className="player-host"
          playsInline
          preload="metadata"
          onContextMenu={(event) => event.preventDefault()}
          onClick={() => {
            if (started) togglePlay();
          }}
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            setDuration(Number.isFinite(video.duration) ? video.duration : 0);
            setVolume(video.volume);
            setMuted(video.muted);
          }}
          onDurationChange={(event) => {
            const video = event.currentTarget;
            if (Number.isFinite(video.duration) && video.duration > 0) setDuration(video.duration);
          }}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onPlay={(event) => {
            setStarted(true);
            setPlaying(true);
            setEnded(false);
            setVolume(event.currentTarget.volume);
            setMuted(event.currentTarget.muted);
          }}
          onPlaying={() => {
            setPlaying(true);
            setWaiting(false);
          }}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setEnded(true);
            setWaiting(false);
            setControlsVisible(true);
          }}
          onWaiting={() => setWaiting(true)}
          onCanPlay={() => setWaiting(false)}
          onVolumeChange={(event) => {
            setVolume(event.currentTarget.volume);
            setMuted(event.currentTarget.muted);
          }}
          onError={() => {
            if (mode === 'progressive') {
              setPlayerError(t('player.interrupted'));
            }
          }}
        />

        {mode === 'unsupported' ? (
          <div className="player-error" role="alert">
            <p>{t('player.unsupported')}</p>
          </div>
        ) : playerError ? (
          <div className="player-error" role="alert">
            <p>{playerError}</p>
          </div>
        ) : showingOverlay ? (
          <div
            className="player-overlay"
            onClick={(event) => {
              if (event.target === event.currentTarget) togglePlay();
            }}
          >
            <button
              className="big-play"
              type="button"
              onClick={togglePlay}
              aria-label={ended ? t('player.playAgain') : t('player.playVideo')}
            >
              <span className="big-play-circle">
                {ended ? <ReplayIcon /> : <PlayIcon />}
              </span>
              <span className="big-play-label">{ended ? t('player.playAgain') : t('player.play')}</span>
            </button>
          </div>
        ) : waiting && started ? (
          <div className="player-overlay is-playing" aria-live="polite">
            <div className="player-spinner" role="status" aria-label={t('player.loadingVideo')} />
          </div>
        ) : null}

        <div
          className={`player-controls${controlsVisible ? '' : ' is-hidden'}`}
          onPointerMove={handleFramePointer}
          onFocus={wakeControls}
        >
          <input
            className="timeline"
            type="range"
            min={0}
            max={duration > 0 ? duration : 0}
            step={0.1}
            value={Math.min(currentTime, duration || 0)}
            onChange={(event) => seekTo(Number(event.target.value))}
            aria-label={t('player.seek')}
            aria-valuetext={t('player.seekAria', {
              current: formatDuration(currentTime),
              total: formatDuration(duration),
            })}
            disabled={!started || duration <= 0}
            style={{ '--progress': `${progressPercent}%` } as CSSProperties}
          />
          <div className="controls-row">
            <button
              className="icon-btn"
              type="button"
              onClick={togglePlay}
              aria-label={playing ? t('player.pause') : ended ? t('player.replay') : t('player.play')}
            >
              {playing ? <PauseIcon /> : ended ? <ReplayIcon /> : <PlayIcon />}
            </button>
            <span className="time-label" aria-live="off">
              {formatDuration(currentTime)} / {formatDuration(duration)}
            </span>
            <span className="controls-spacer" />
            <div className="volume-control">
              <button
                className="icon-btn"
                type="button"
                onClick={toggleMute}
                aria-label={muted || volume === 0 ? t('player.unmute') : t('player.mute')}
              >
                <VolumeIcon muted={muted || volume === 0} />
              </button>
              <input
                className="volume-slider"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(event) => changeVolume(Number(event.target.value))}
                aria-label={t('player.volume')}
              />
            </div>
            <button
              className="icon-btn"
              type="button"
              onClick={toggleFullscreen}
              aria-label={fullscreen ? t('player.exitFullscreen') : t('player.enterFullscreen')}
            >
              <FullscreenIcon active={fullscreen} />
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
