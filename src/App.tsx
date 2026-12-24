import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BroadcastState,
  CameraSource,
  LineKind,
  RoomMode,
  VarLine,
  VarStatus,
  ViewMode,
} from './types';

const STATUS_OPTIONS: VarStatus[] = [
  'IDLE',
  'CHECKING',
  'REVIEW',
  'OFFSIDE',
  'PENALTY',
  'HANDBALL',
  'FOUL',
  'NO FOUL',
  'GOAL CONFIRMED',
  'GOAL LINE CHECK',
  'MISTAKEN IDENTITY',
];

const FRAME_STEP_SEC = 1 / 30;

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function parseClockToSec(raw: string): number {
  const parts = raw.split(':');
  if (parts.length !== 2) return 0;
  const m = Number(parts[0]) || 0;
  const s = Number(parts[1]) || 0;
  return Math.max(0, m * 60 + s);
}

function getInitialView(): ViewMode {
  const params = new URLSearchParams(window.location.search);
  const v = params.get('view');
  if (v === 'output' || v === 'broadcast') return 'broadcast';
  if (v === 'cam') return 'cam';
  return 'room';
}

function getInitialRoom(): string {
  const params = new URLSearchParams(window.location.search);
  const r = params.get('room');
  if (r && r.trim()) return r.trim().toUpperCase();
  return 'ROOM-1';
}

function makeDefaultState(roomCode: string): BroadcastState {
  return {
    roomCode,
    matchTitle: '',
    clockSec: 0,
    clockRunning: false,
    halfLabel: 'H1',
    logoDataUrl: null,
    brandText: 'SVAR',
    homeTeam: '',
    awayTeam: '',
    homeScore: 0,
    awayScore: 0,
    status: 'IDLE',
    activeCamId: null,
    altCamId: null,
    replayMode: 'LIVE',
    replayDataUrl: null,
    videoSeekSec: null,
    videoPlaying: false,
    zoom: 1,
    pan: { x: 0, y: 0 },
    showScoreboard: true,
    showBanner: true,
    showSideStack: true,
    showGoalLineGuides: false,
    accentColor: '#10b981',
    lines: [],
    logs: [],
  };
}

interface SyncMessage {
  type: 'STATE' | 'CAM_META' | 'CAM_FRAME' | 'CAM_LEAVE' | 'REQUEST_SYNC';
  roomCode: string;
  camId?: string;
  code?: string;
  name?: string;
  frameDataUrl?: string;
  state?: BroadcastState;
}

export default function App() {
  const [view, setView] = useState<ViewMode>(getInitialView);
  const [roomCode, setRoomCode] = useState<string>(getInitialRoom);
  const [roomMode, setRoomMode] = useState<RoomMode>('LIVE');
  const [manualStripOpen, setManualStripOpen] = useState(false);

  const [camId] = useState<string>(() => `cam-${Math.random().toString(36).slice(2, 8)}`);
  const [camCode, setCamCode] = useState('CAM 1');
  const [camName, setCamName] = useState('');
  const [camLive, setCamLive] = useState(false);
  const [cameras, setCameras] = useState<CameraSource[]>([]);

  const [hasVideoSource, setHasVideoSource] = useState(false);
  const [videoCurrentSec, setVideoCurrentSec] = useState(0);
  const [videoDurationSec, setVideoDurationSec] = useState(0);
  const [videoPlaying, setVideoPlaying] = useState(false);

  const [drawKind, setDrawKind] = useState<LineKind>('goalline');
  const [drawEnabled, setDrawEnabled] = useState(false);
  const [pendingPt, setPendingPt] = useState<{ x: number; y: number } | null>(null);
  const [clockInput, setClockInput] = useState('00:00');
  const [noteInput, setNoteInput] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  const [state, setState] = useState<BroadcastState>(() => makeDefaultState(getInitialRoom()));

  const channelRef = useRef<BroadcastChannel | null>(null);
  const localCamVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const frameTimerRef = useRef<number | null>(null);
  const fileVideoInputRef = useRef<HTMLInputElement | null>(null);

  const framesRef = useRef<Map<string, string>>(new Map());
  const [frameTick, setFrameTick] = useState(0);

  const mainVideoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;

  const outputUrl = useMemo(() => {
    const u = new URL(window.location.href);
    u.searchParams.set('room', roomCode);
    u.searchParams.set('view', 'output');
    return u.toString();
  }, [roomCode]);

  const camUrl = useMemo(() => {
    const u = new URL(window.location.href);
    u.searchParams.set('room', roomCode);
    u.searchParams.set('view', 'cam');
    return u.toString();
  }, [roomCode]);

  useEffect(() => {
    const u = new URL(window.location.href);
    u.searchParams.set('room', roomCode);
    if (view === 'broadcast') u.searchParams.set('view', 'output');
    else if (view === 'cam') u.searchParams.set('view', 'cam');
    else u.searchParams.delete('view');
    window.history.replaceState({}, '', u.toString());
  }, [roomCode, view]);

  useEffect(() => {
    const ch = new BroadcastChannel(`svar-sync-${roomCode}`);
    channelRef.current = ch;

    ch.onmessage = (ev: MessageEvent<SyncMessage>) => {
      const msg = ev.data;
      if (!msg || msg.roomCode !== roomCode) return;

      if (msg.type === 'REQUEST_SYNC' && view === 'room') {
        ch.postMessage({ type: 'STATE', roomCode, state: stateRef.current });
      } else if (msg.type === 'STATE' && msg.state) {
        setState(msg.state);
        if (typeof msg.state.videoSeekSec === 'number' && mainVideoRef.current) {
          const target = msg.state.videoSeekSec;
          if (Math.abs(mainVideoRef.current.currentTime - target) > 0.08) {
            mainVideoRef.current.currentTime = target;
          }
          setVideoCurrentSec(target);
        }
        if (mainVideoRef.current) {
          if (msg.state.videoPlaying && mainVideoRef.current.paused) {
            mainVideoRef.current.play().catch(() => {});
          } else if (!msg.state.videoPlaying && !mainVideoRef.current.paused) {
            mainVideoRef.current.pause();
          }
        }
      } else if (msg.type === 'CAM_META' && msg.camId) {
        setCameras((prev) => {
          const rest = prev.filter((c) => c.id !== msg.camId);
          return [
            ...rest,
            {
              id: msg.camId!,
              code: msg.code || 'CAM',
              name: msg.name || '',
              updatedAt: Date.now(),
            },
          ];
        });
      } else if (msg.type === 'CAM_FRAME' && msg.camId && msg.frameDataUrl) {
        framesRef.current.set(msg.camId, msg.frameDataUrl);
        setCameras((prev) => {
          const existing = prev.find((c) => c.id === msg.camId);
          if (existing) {
            return prev.map((c) =>
              c.id === msg.camId
                ? { ...c, code: msg.code || c.code, name: msg.name ?? c.name, updatedAt: Date.now() }
                : c
            );
          }
          return [
            ...prev,
            { id: msg.camId!, code: msg.code || 'CAM', name: msg.name || '', updatedAt: Date.now() },
          ];
        });
        setFrameTick((t) => t + 1);
      } else if (msg.type === 'CAM_LEAVE' && msg.camId) {
        framesRef.current.delete(msg.camId);
        setCameras((prev) => prev.filter((c) => c.id !== msg.camId));
        setFrameTick((t) => t + 1);
      }
    };

    if (view === 'broadcast') {
      ch.postMessage({ type: 'REQUEST_SYNC', roomCode });
    }

    return () => {
      ch.close();
      channelRef.current = null;
    };
  }, [roomCode, view]);

  useEffect(() => {
    if (view !== 'room' || !state.clockRunning) return;
    const id = window.setInterval(() => {
      setState((prev) => {
        const next = { ...prev, clockSec: prev.clockSec + 1 };
        channelRef.current?.postMessage({ type: 'STATE', roomCode, state: next });
        return next;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [view, state.clockRunning, roomCode]);

  useEffect(() => {
    setClockInput(formatClock(state.clockSec));
  }, [state.clockSec]);

  const publishState = (updater: (prev: BroadcastState) => BroadcastState) => {
    setState((prev) => {
      const next = updater(prev);
      channelRef.current?.postMessage({ type: 'STATE', roomCode, state: next });
      return next;
    });
  };

  const switchRoomMode = (nextMode: RoomMode) => {
    setRoomMode(nextMode);
    if (nextMode === 'LIVE') {
      setDrawEnabled(false);
      setPendingPt(null);
    }
  };

  const stopCamStream = () => {
    if (frameTimerRef.current) {
      window.clearInterval(frameTimerRef.current);
      frameTimerRef.current = null;
    }
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    if (localCamVideoRef.current) localCamVideoRef.current.srcObject = null;
    channelRef.current?.postMessage({ type: 'CAM_LEAVE', roomCode, camId });
    setCamLive(false);
  };

  const toggleCamLive = async () => {
    if (camLive) {
      stopCamStream();
      return;
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    localStreamRef.current = stream;
    if (localCamVideoRef.current) {
      localCamVideoRef.current.srcObject = stream;
    }
    setCamLive(true);

    const grabCanvas = document.createElement('canvas');
    frameTimerRef.current = window.setInterval(() => {
      const vid = localCamVideoRef.current;
      if (!vid || !vid.videoWidth) return;
      grabCanvas.width = 640;
      grabCanvas.height = 360;
      const ctx = grabCanvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(vid, 0, 0, grabCanvas.width, grabCanvas.height);
      const frameDataUrl = grabCanvas.toDataURL('image/jpeg', 0.65);
      framesRef.current.set(camId, frameDataUrl);
      setFrameTick((t) => t + 1);
      channelRef.current?.postMessage({
        type: 'CAM_FRAME',
        roomCode,
        camId,
        code: camCode || 'CAM',
        name: camName,
        frameDataUrl,
      });
    }, 140);
  };

  useEffect(() => {
    return () => {
      if (frameTimerRef.current) window.clearInterval(frameTimerRef.current);
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  void frameTick;
  const mainFrame = state.activeCamId ? framesRef.current.get(state.activeCamId) ?? null : null;
  const altFrame = state.altCamId ? framesRef.current.get(state.altCamId) ?? null : null;
  const hasActiveSource = Boolean(mainFrame || hasVideoSource || state.replayDataUrl);
  const showOverlays = hasActiveSource || state.lines.length > 0;
  const canDrawOnCanvas = view === 'room' && roomMode === 'VAR' && drawEnabled && hasActiveSource;
  const showVarStrip =
    roomMode === 'VAR' || manualStripOpen || (view === 'room' && hasActiveSource);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.floor(rect.width));
    canvas.height = Math.max(1, Math.floor(rect.height));

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!showOverlays) return;

    if (state.showGoalLineGuides) {
      ctx.save();
      ctx.setLineDash([7, 7]);
      ctx.strokeStyle = 'rgba(234, 179, 8, 0.35)';
      ctx.lineWidth = 1.5;
      for (const ratio of [0.18, 0.82]) {
        ctx.beginPath();
        ctx.moveTo(canvas.width * ratio, canvas.height * 0.22);
        ctx.lineTo(canvas.width * ratio * 0.88 + canvas.width * 0.06 * ratio, canvas.height * 0.96);
        ctx.stroke();
      }
      ctx.restore();
    }

    for (const line of state.lines) {
      const x1 = line.a.x * canvas.width;
      const y1 = line.a.y * canvas.height;
      const x2 = line.b.x * canvas.width;
      const y2 = line.b.y * canvas.height;

      const color =
        line.kind === 'goalline'
          ? '#eab308'
          : line.kind === 'attack'
          ? '#ef4444'
          : '#10b981';

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineWidth = line.kind === 'goalline' ? 4 : 3;
      ctx.strokeStyle = color;
      ctx.stroke();

      if (line.kind === 'goalline') {
        ctx.fillStyle = 'rgba(234, 179, 8, 0.95)';
        ctx.font = '700 11px Inter, sans-serif';
        ctx.fillText('GOAL LINE', (x1 + x2) / 2 + 6, (y1 + y2) / 2 - 6);
      }

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x1, y1, 5, 0, Math.PI * 2);
      ctx.arc(x2, y2, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (pendingPt) {
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(pendingPt.x * canvas.width, pendingPt.y * canvas.height, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }, [state.lines, state.showGoalLineGuides, pendingPt, state.zoom, state.pan, view, showOverlays]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canDrawOnCanvas) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pt = {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    };

    if (!pendingPt) {
      setPendingPt(pt);
      return;
    }

    const newLine: VarLine = {
      id: `${Date.now()}`,
      kind: drawKind,
      a: pendingPt,
      b: pt,
    };
    setPendingPt(null);
    publishState((prev) => ({
      ...prev,
      lines: [...prev.lines, newLine],
      status: drawKind === 'goalline' ? 'GOAL LINE CHECK' : prev.status,
    }));
  };

  const undoLastLine = () => {
    setPendingPt(null);
    publishState((prev) => ({
      ...prev,
      lines: prev.lines.slice(0, -1),
    }));
  };

  const freezeCurrentFrame = () => {
    const frame = state.activeCamId ? framesRef.current.get(state.activeCamId) : null;
    if (frame) {
      publishState((prev) => ({
        ...prev,
        replayMode: 'FROZEN',
        replayDataUrl: frame,
        videoPlaying: false,
        status: prev.status === 'IDLE' ? 'REVIEW' : prev.status,
      }));
      return;
    }
    const vid = mainVideoRef.current;
    if (!vid || !vid.videoWidth) return;
    vid.pause();
    const off = document.createElement('canvas');
    off.width = vid.videoWidth;
    off.height = vid.videoHeight;
    const ctx = off.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0);
    const dataUrl = off.toDataURL('image/jpeg', 0.85);
    publishState((prev) => ({
      ...prev,
      replayMode: 'FROZEN',
      replayDataUrl: dataUrl,
      videoPlaying: false,
      videoSeekSec: vid.currentTime,
      status: prev.status === 'IDLE' ? 'REVIEW' : prev.status,
    }));
  };

  const togglePlayVideo = () => {
    const vid = mainVideoRef.current;
    if (!vid) return;
    if (state.replayMode === 'FROZEN') {
      publishState((prev) => ({ ...prev, replayMode: 'LIVE', videoPlaying: true }));
      vid.play().catch(() => {});
      return;
    }
    if (vid.paused) {
      vid.play().catch(() => {});
      setVideoPlaying(true);
      publishState((prev) => ({ ...prev, videoPlaying: true }));
    } else {
      vid.pause();
      setVideoPlaying(false);
      publishState((prev) => ({ ...prev, videoPlaying: false }));
    }
  };

  const stepFrame = (deltaSec: number) => {
    const vid = mainVideoRef.current;
    if (!vid) return;
    vid.pause();
    const nextSec = Math.max(0, Math.min(vid.duration || Infinity, vid.currentTime + deltaSec));
    vid.currentTime = nextSec;
    setVideoCurrentSec(nextSec);
    setVideoPlaying(false);
    publishState((prev) => ({
      ...prev,
      replayMode: 'LIVE',
      videoPlaying: false,
      videoSeekSec: nextSec,
    }));
  };

  const seekVideo = (sec: number) => {
    const vid = mainVideoRef.current;
    if (!vid) return;
    vid.currentTime = sec;
    setVideoCurrentSec(sec);
    publishState((prev) => ({
      ...prev,
      replayMode: 'LIVE',
      videoSeekSec: sec,
    }));
  };

  const handleVideoFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    setHasVideoSource(true);
    setVideoPlaying(true);
    setRoomMode('VAR');
    if (mainVideoRef.current) {
      mainVideoRef.current.src = url;
      mainVideoRef.current.play().catch(() => {});
    }
    publishState((prev) => ({
      ...prev,
      activeCamId: null,
      replayMode: 'LIVE',
      videoPlaying: true,
      videoSeekSec: 0,
    }));
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : null;
      publishState((prev) => ({ ...prev, logoDataUrl: result }));
    };
    reader.readAsDataURL(file);
  };

  const addLog = (overrideStatus?: VarStatus) => {
    const activeCam = cameras.find((c) => c.id === state.activeCamId);
    const sec = mainVideoRef.current ? mainVideoRef.current.currentTime : state.clockSec;
    const chosenStatus = overrideStatus ?? state.status;
    publishState((prev) => ({
      ...prev,
      status: chosenStatus,
      logs: [
        {
          id: `${Date.now()}`,
          timeLabel: formatClock(sec),
          videoSec: sec,
          status: chosenStatus,
          camCode: activeCam?.code ?? 'VIDEO',
          note: noteInput.trim() || chosenStatus,
        },
        ...prev.logs,
      ],
    }));
    setNoteInput('');
  };

  const jumpToLog = (sec: number) => {
    publishState((prev) => ({
      ...prev,
      replayMode: 'LIVE',
      videoPlaying: false,
      videoSeekSec: sec,
    }));
    if (mainVideoRef.current) {
      mainVideoRef.current.pause();
      mainVideoRef.current.currentTime = sec;
      setVideoCurrentSec(sec);
      setVideoPlaying(false);
    }
  };

  const copyOutputLink = async () => {
    await navigator.clipboard.writeText(outputUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  const activeCamObj = cameras.find((c) => c.id === state.activeCamId);
  const altCamObj = cameras.find((c) => c.id === state.altCamId);

  const renderBroadcastStage = (isFullscreenOutput: boolean) => (
    <div
      className={`stage-wrap ${isFullscreenOutput ? 'fullscreen-output' : ''}`}
      style={{ '--accent': state.accentColor } as React.CSSProperties}
    >
      <div className={`broadcast-grid ${state.showSideStack ? '' : 'single-col'}`}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          <div className="main-screen">
            {state.showScoreboard && (
              <div className="scoreboard">
                {state.logoDataUrl && (
                  <img src={state.logoDataUrl} alt="Logo" className="scoreboard-logo" />
                )}
                <span>
                  {state.halfLabel} {formatClock(state.clockSec)}
                </span>
                {(state.homeTeam || state.awayTeam) && (
                  <>
                    <span>{state.homeTeam || 'A'}</span>
                    <span className="score-pill">{state.homeScore}</span>
                    <span>-</span>
                    <span className="score-pill">{state.awayScore}</span>
                    <span>{state.awayTeam || 'B'}</span>
                  </>
                )}
              </div>
            )}

            {state.matchTitle && <div className="match-tag">{state.matchTitle}</div>}

            {state.replayMode === 'FROZEN' && state.replayDataUrl ? (
              <img
                src={state.replayDataUrl}
                alt="VAR Frozen Frame"
                className="media-layer"
                style={{
                  transform: `scale(${state.zoom}) translate(${state.pan.x}%, ${state.pan.y}%)`,
                }}
              />
            ) : mainFrame ? (
              <img
                src={mainFrame}
                alt="Main Cam"
                className="media-layer"
                style={{
                  transform: `scale(${state.zoom}) translate(${state.pan.x}%, ${state.pan.y}%)`,
                }}
              />
            ) : (
              <video
                ref={mainVideoRef}
                playsInline
                muted
                onLoadedMetadata={() => {
                  if (mainVideoRef.current) {
                    setVideoDurationSec(mainVideoRef.current.duration || 0);
                    setHasVideoSource(true);
                  }
                }}
                onTimeUpdate={() => {
                  if (mainVideoRef.current) {
                    setVideoCurrentSec(mainVideoRef.current.currentTime);
                  }
                }}
                onPlay={() => setVideoPlaying(true)}
                onPause={() => setVideoPlaying(false)}
                className="media-layer"
                style={{
                  display: hasVideoSource ? 'block' : 'none',
                  transform: `scale(${state.zoom}) translate(${state.pan.x}%, ${state.pan.y}%)`,
                }}
              />
            )}

            {!hasActiveSource && (
              <div className="empty-state">
                <div className="empty-state-icon">+</div>
                <div className="empty-state-title">Chưa có nguồn video hoặc camera</div>
                <div className="empty-state-sub">
                  Tải video trận đấu lên để tua từng khung hình và kẻ vạch VAR, hoặc mở Góc Cam.
                </div>
                {view === 'room' && (
                  <div className="row">
                    <button
                      type="button"
                      className="btn active"
                      onClick={() => fileVideoInputRef.current?.click()}
                    >
                      + Tải video trận đấu lên
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setView('cam')}
                    >
                      Kết nối Camera
                    </button>
                  </div>
                )}
              </div>
            )}

            <canvas
              ref={canvasRef}
              className={`line-canvas ${canDrawOnCanvas ? 'drawing' : ''}`}
              onClick={handleCanvasClick}
            />
          </div>

          {!isFullscreenOutput && showVarStrip && (
            <div className="var-strip" role="toolbar" aria-label="Điều khiển khung hình và kẻ vạch">
              <button
                type="button"
                className={`btn ${videoPlaying ? 'active' : ''}`}
                onClick={togglePlayVideo}
                disabled={!hasVideoSource && !mainFrame}
              >
                {videoPlaying ? 'Tạm dừng' : 'Phát'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => stepFrame(-FRAME_STEP_SEC)}
                disabled={!hasVideoSource}
                title="Lùi 1 khung hình"
              >
                -1F
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => stepFrame(FRAME_STEP_SEC)}
                disabled={!hasVideoSource}
                title="Tiến 1 khung hình"
              >
                +1F
              </button>
              <input
                type="range"
                className="timeline-range"
                min={0}
                max={videoDurationSec || 100}
                step={0.05}
                value={Math.min(videoCurrentSec, videoDurationSec || 100)}
                disabled={!hasVideoSource}
                onChange={(e) => seekVideo(Number(e.target.value))}
              />
              <span className="timeline-time">
                {formatClock(videoCurrentSec)}/{formatClock(videoDurationSec)}
              </span>

              {(roomMode === 'VAR' || manualStripOpen) && (
                <>
                  <span className="strip-divider" />
                  <span className="toolbar-label">Vạch</span>

                  <button
                    type="button"
                    className={`btn ${drawEnabled ? 'active' : ''}`}
                    disabled={!hasActiveSource}
                    onClick={() => {
                      setRoomMode('VAR');
                      setDrawEnabled((v) => !v);
                      setPendingPt(null);
                    }}
                  >
                    {drawEnabled ? 'Bật' : 'Tắt'}
                  </button>
                  <button
                    type="button"
                    className={`btn tool-gold ${drawEnabled && drawKind === 'goalline' ? 'active' : ''}`}
                    disabled={!hasActiveSource}
                    onClick={() => {
                      setRoomMode('VAR');
                      setDrawEnabled(true);
                      setDrawKind('goalline');
                    }}
                  >
                    Goal Line
                  </button>
                  <button
                    type="button"
                    className={`btn tool-red ${drawEnabled && drawKind === 'attack' ? 'active' : ''}`}
                    disabled={!hasActiveSource}
                    onClick={() => {
                      setRoomMode('VAR');
                      setDrawEnabled(true);
                      setDrawKind('attack');
                    }}
                  >
                    Line Đỏ
                  </button>
                  <button
                    type="button"
                    className={`btn ${drawEnabled && drawKind === 'defense' ? 'active' : ''}`}
                    disabled={!hasActiveSource}
                    onClick={() => {
                      setRoomMode('VAR');
                      setDrawEnabled(true);
                      setDrawKind('defense');
                    }}
                  >
                    Line Xanh
                  </button>
                  <button
                    type="button"
                    className={`btn ${state.showGoalLineGuides ? 'active' : ''}`}
                    disabled={!hasActiveSource}
                    onClick={() =>
                      publishState((prev) => ({
                        ...prev,
                        showGoalLineGuides: !prev.showGoalLineGuides,
                      }))
                    }
                  >
                    Lưới
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={undoLastLine}
                    disabled={state.lines.length === 0}
                  >
                    Hoàn tác
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={state.lines.length === 0}
                    onClick={() => {
                      setPendingPt(null);
                      publishState((prev) => ({ ...prev, lines: [] }));
                    }}
                  >
                    Xóa hết
                  </button>
                  <button
                    type="button"
                    className="btn active"
                    disabled={!hasActiveSource}
                    onClick={freezeCurrentFrame}
                  >
                    Đóng băng
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {state.showSideStack && (
          <div className="side-stack">
            {roomMode === 'LIVE' && (
              <button
                type="button"
                className="btn active btn-quick-var"
                onClick={() => addLog('REVIEW')}
              >
                Lưu mốc VAR
              </button>
            )}

            <div className="side-box side-cam-box">
              <div className="side-cam-media">
                {altFrame ? (
                  <img src={altFrame} alt="Alt Cam" className="media-layer" />
                ) : (
                  <div className="empty-state" style={{ padding: 12 }}>
                    <div className="empty-state-sub">Chưa gán góc phụ</div>
                  </div>
                )}
              </div>
              <div className="side-footer">
                <span>
                  {altCamObj
                    ? [altCamObj.code, altCamObj.name].filter(Boolean).join(' • ')
                    : 'CAM PHỤ'}
                </span>
              </div>
            </div>

            <div className="side-box side-log-box">
              <div className="side-footer">
                <span>Mốc VAR ({state.logs.length})</span>
                <span>{activeCamObj?.code ?? 'VIDEO'}</span>
              </div>
              <div className="log-list">
                {state.logs.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="log-item"
                    onClick={() => jumpToLog(item.videoSec)}
                    title="Bấm để tua tới mốc này"
                  >
                    <strong>{item.timeLabel}</strong> — {item.status}
                    {item.note && item.note !== item.status ? ` (${item.note})` : ''}
                  </button>
                ))}
                {state.logs.length === 0 && (
                  <div className="empty-note">Lưu mốc để tua nhanh tới giây cần soi.</div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {state.showBanner && (
        <div className="status-banner">
          <div className="banner-tag">
            {state.logoDataUrl && (
              <img src={state.logoDataUrl} alt="Logo" className="scoreboard-logo" />
            )}
            <span>{state.brandText}</span>
          </div>
          <div className="banner-state">
            {state.replayMode === 'FROZEN' ? 'FREEZE' : 'LIVE'}
          </div>
          <div className="banner-detail">{state.status}</div>
        </div>
      )}
    </div>
  );

  if (view === 'broadcast') {
    return (
      <>
        {renderBroadcastStage(true)}
        <div style={{ position: 'fixed', top: 12, right: 12, zIndex: 50 }}>
          <button type="button" className="btn active" onClick={() => setView('room')}>
            Về Phòng VAR
          </button>
        </div>
      </>
    );
  }

  if (view === 'cam') {
    return (
      <div className="cam-shell">
        <div className="card">
          <h3>Góc Cam — {roomCode}</h3>
          <div className="row">
            <input
              className="input"
              value={roomCode}
              onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
              placeholder="Mã phòng"
            />
            <input
              className="input"
              value={camCode}
              onChange={(e) => setCamCode(e.target.value)}
              placeholder="CAM 1"
            />
            <input
              className="input"
              value={camName}
              onChange={(e) => setCamName(e.target.value)}
              placeholder="Tên góc (tùy chọn)"
            />
          </div>
          <div className="row">
            <button type="button" className={`btn ${camLive ? 'active' : ''}`} onClick={toggleCamLive}>
              {camLive ? 'Dừng phát' : 'Bật Cam'}
            </button>
            <button type="button" className="btn" onClick={() => setView('room')}>
              Về Phòng VAR
            </button>
          </div>
          <div className="main-screen" style={{ minHeight: 240 }}>
            <video ref={localCamVideoRef} autoPlay playsInline muted className="media-layer" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ '--accent': state.accentColor } as React.CSSProperties}>
      <header className="topbar">
        <div className="brand">
          {state.logoDataUrl && (
            <img src={state.logoDataUrl} alt="Logo" className="brand-logo" />
          )}
          <span>{state.brandText}</span>
          <span className="brand-pill">{roomCode}</span>
          <div className="mode-switch" role="tablist" aria-label="Chế độ phòng">
            <button
              type="button"
              role="tab"
              aria-selected={roomMode === 'LIVE'}
              className={`btn ${roomMode === 'LIVE' ? 'active' : ''}`}
              onClick={() => switchRoomMode('LIVE')}
            >
              LIVE
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={roomMode === 'VAR'}
              className={`btn ${roomMode === 'VAR' ? 'active' : ''}`}
              onClick={() => switchRoomMode('VAR')}
            >
              VAR
            </button>
          </div>
        </div>

        <div className="room-bar">
          <input
            className="input"
            style={{ width: 96 }}
            value={roomCode}
            onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
          />
          <button type="button" className="btn" onClick={copyOutputLink}>
            {copiedLink ? 'Đã copy' : 'Copy Link Output'}
          </button>
          <button type="button" className="btn active" onClick={() => setView('broadcast')}>
            Màn Trình Chiếu
          </button>
          <button
            type="button"
            className={`btn ${manualStripOpen ? 'active' : ''}`}
            onClick={() => setManualStripOpen((v) => !v)}
          >
            {manualStripOpen ? 'Ẩn Công Cụ' : 'Bật Công Cụ'}
          </button>
          <button
            type="button"
            className={`btn ${!hasActiveSource ? 'muted-source' : ''}`}
            onClick={() => setView('cam')}
          >
            Mở Góc Cam
          </button>
          <button
            type="button"
            className={`btn ${!hasActiveSource ? 'muted-source' : ''}`}
            onClick={() => fileVideoInputRef.current?.click()}
          >
            Mở Video File
          </button>
          <input
            ref={fileVideoInputRef}
            type="file"
            accept="video/*"
            onChange={handleVideoFileUpload}
            style={{ display: 'none' }}
          />
        </div>
      </header>

      {renderBroadcastStage(false)}

      <section className="deck-grid">
        <div className="card">
          <h3>Góc Cam ({cameras.length})</h3>
          <div className="row">
            {cameras.map((cam) => (
              <button
                key={cam.id}
                type="button"
                className={`cam-chip ${state.activeCamId === cam.id ? 'active' : ''}`}
                onClick={() =>
                  publishState((prev) => ({
                    ...prev,
                    activeCamId: cam.id,
                    replayMode: 'LIVE',
                  }))
                }
              >
                MAIN: {cam.code} {cam.name ? `• ${cam.name}` : ''}
              </button>
            ))}
            {cameras.length === 0 && (
              <div className="empty-note">Chưa có camera nào phát.</div>
            )}
          </div>
          {cameras.length > 0 && (
            <div className="row">
              {cameras.map((cam) => (
                <button
                  key={`alt-${cam.id}`}
                  type="button"
                  className={`cam-chip ${state.altCamId === cam.id ? 'active' : ''}`}
                  onClick={() =>
                    publishState((prev) => ({ ...prev, altCamId: cam.id }))
                  }
                >
                  ALT: {cam.code}
                </button>
              ))}
            </div>
          )}
          <div className="empty-note">Link cam: {camUrl}</div>
        </div>

        <div className="card">
          <h3>Soi pha & Zoom</h3>
          <div className="row">
            <button
              type="button"
              className="btn active"
              disabled={!hasActiveSource}
              onClick={freezeCurrentFrame}
            >
              Đóng băng
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => publishState((prev) => ({ ...prev, replayMode: 'LIVE' }))}
            >
              Về Live
            </button>
          </div>
          <div className="row">
            <label style={{ fontSize: 12, color: 'var(--muted)' }}>
              Zoom: {state.zoom.toFixed(1)}x
            </label>
            <input
              type="range"
              min={1}
              max={2.5}
              step={0.1}
              value={state.zoom}
              onChange={(e) =>
                publishState((prev) => ({ ...prev, zoom: Number(e.target.value) }))
              }
            />
          </div>
        </div>

        <div className="card">
          <h3>Trận đấu, Giờ & Logo</h3>
          <div className="row">
            <input
              className="input"
              style={{ flex: 1 }}
              value={state.matchTitle}
              onChange={(e) => publishState((prev) => ({ ...prev, matchTitle: e.target.value }))}
              placeholder="Tiêu đề (tùy chọn)"
            />
            <input
              className="input"
              style={{ width: 80 }}
              value={state.brandText}
              onChange={(e) => publishState((prev) => ({ ...prev, brandText: e.target.value }))}
              placeholder="Brand"
            />
          </div>
          <div className="row">
            <select
              className="select"
              value={state.halfLabel}
              onChange={(e) =>
                publishState((prev) => ({
                  ...prev,
                  halfLabel: e.target.value as BroadcastState['halfLabel'],
                }))
              }
            >
              <option value="H1">H1</option>
              <option value="H2">H2</option>
              <option value="ET">ET</option>
              <option value="FT">FT</option>
            </select>
            <input
              className="input"
              style={{ width: 74 }}
              value={clockInput}
              onChange={(e) => setClockInput(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              onClick={() =>
                publishState((prev) => ({
                  ...prev,
                  clockSec: parseClockToSec(clockInput),
                }))
              }
            >
              Set giờ
            </button>
            <button
              type="button"
              className={`btn ${state.clockRunning ? 'active' : ''}`}
              onClick={() =>
                publishState((prev) => ({ ...prev, clockRunning: !prev.clockRunning }))
              }
            >
              {state.clockRunning ? 'Dừng' : 'Chạy'}
            </button>
          </div>
          <div className="row">
            <input
              className="input"
              style={{ width: 76 }}
              value={state.homeTeam}
              onChange={(e) => publishState((prev) => ({ ...prev, homeTeam: e.target.value }))}
              placeholder="Đội 1"
            />
            <input
              type="number"
              className="input"
              style={{ width: 54 }}
              value={state.homeScore}
              onChange={(e) =>
                publishState((prev) => ({ ...prev, homeScore: Number(e.target.value) || 0 }))
              }
            />
            <input
              type="number"
              className="input"
              style={{ width: 54 }}
              value={state.awayScore}
              onChange={(e) =>
                publishState((prev) => ({ ...prev, awayScore: Number(e.target.value) || 0 }))
              }
            />
            <input
              className="input"
              style={{ width: 76 }}
              value={state.awayTeam}
              onChange={(e) => publishState((prev) => ({ ...prev, awayTeam: e.target.value }))}
              placeholder="Đội 2"
            />
            <input
              type="color"
              value={state.accentColor}
              onChange={(e) => publishState((prev) => ({ ...prev, accentColor: e.target.value }))}
            />
          </div>
          <div className="row">
            <label className="btn" style={{ fontSize: 12 }}>
              Tải Logo
              <input
                type="file"
                accept="image/*"
                onChange={handleLogoUpload}
                style={{ display: 'none' }}
              />
            </label>
            {state.logoDataUrl && (
              <button
                type="button"
                className="btn"
                onClick={() => publishState((prev) => ({ ...prev, logoDataUrl: null }))}
              >
                Xóa Logo
              </button>
            )}
          </div>
        </div>

        <div className="card">
          <h3>Hiển thị & Mốc VAR</h3>
          <div className="row">
            <button
              type="button"
              className={`btn ${state.showScoreboard ? 'active' : ''}`}
              onClick={() =>
                publishState((prev) => ({ ...prev, showScoreboard: !prev.showScoreboard }))
              }
            >
              Tỉ số
            </button>
            <button
              type="button"
              className={`btn ${state.showSideStack ? 'active' : ''}`}
              onClick={() =>
                publishState((prev) => ({ ...prev, showSideStack: !prev.showSideStack }))
              }
            >
              Cột phụ
            </button>
            <button
              type="button"
              className={`btn ${state.showBanner ? 'active' : ''}`}
              onClick={() =>
                publishState((prev) => ({ ...prev, showBanner: !prev.showBanner }))
              }
            >
              Banner
            </button>
          </div>
          <div className="row">
            <select
              className="select"
              value={state.status}
              onChange={(e) =>
                publishState((prev) => ({ ...prev, status: e.target.value as VarStatus }))
              }
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
            <input
              className="input"
              style={{ flex: 1 }}
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="Ghi chú..."
            />
            <button type="button" className="btn active" onClick={() => addLog()}>
              Lưu mốc
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
