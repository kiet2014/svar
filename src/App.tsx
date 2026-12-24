import React, { useEffect, useMemo, useRef, useState } from 'react';
import { joinRoom } from 'trystero';
import type {
  BroadcastState,
  CameraSource,
  LineKind,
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

type RoomHandle = ReturnType<typeof joinRoom>;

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
  return 'SVAR-01';
}

function makeDefaultState(roomCode: string): BroadcastState {
  return {
    roomCode,
    matchTitle: 'GIẢI PHỦI ĐƯỜNG PHỐ',
    clockSec: 70 * 60 + 13,
    clockRunning: false,
    halfLabel: 'H2',
    logoDataUrl: null,
    brandText: 'SVAR',
    homeTeam: 'HOME',
    awayTeam: 'AWAY',
    homeScore: 1,
    awayScore: 1,
    status: 'IDLE',
    activeCamPeerId: null,
    altCamPeerId: null,
    replayMode: 'LIVE',
    replayDataUrl: null,
    zoom: 1,
    pan: { x: 0, y: 0 },
    showScoreboard: true,
    showBanner: true,
    showSideStack: true,
    showGoalLineGuides: true,
    accentColor: '#00e5b0',
    lines: [],
    logs: [],
  };
}

export default function App() {
  const [view, setView] = useState<ViewMode>(getInitialView);
  const [roomCode, setRoomCode] = useState<string>(getInitialRoom);
  const [connected, setConnected] = useState(false);

  const [camCode, setCamCode] = useState('CAM-1');
  const [camName, setCamName] = useState('Góc cột dọc trái');
  const [camLive, setCamLive] = useState(false);
  const [cameras, setCameras] = useState<CameraSource[]>([]);

  const [drawKind, setDrawKind] = useState<LineKind>('goalline');
  const [drawEnabled, setDrawEnabled] = useState(true);
  const [pendingPt, setPendingPt] = useState<{ x: number; y: number } | null>(null);
  const [clockInput, setClockInput] = useState('70:13');
  const [noteInput, setNoteInput] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  const [state, setState] = useState<BroadcastState>(() => makeDefaultState(getInitialRoom()));

  const localCamVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const [streamTick, setStreamTick] = useState(0);

  const mainVideoRef = useRef<HTMLVideoElement | null>(null);
  const altVideoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const roomRef = useRef<RoomHandle | null>(null);
  const sendStateRef = useRef<((data: BroadcastState, targetPeers?: string | string[]) => void) | null>(null);
  const sendCamMetaRef = useRef<
    ((data: { code: string; name: string }, targetPeers?: string | string[]) => void) | null
  >(null);

  const stateRef = useRef(state);
  stateRef.current = state;

  const camMetaRef = useRef({ code: camCode, name: camName, live: camLive });
  camMetaRef.current = { code: camCode, name: camName, live: camLive };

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
    if (view !== 'room' || !state.clockRunning) return;
    const id = window.setInterval(() => {
      setState((prev) => {
        const next = { ...prev, clockSec: prev.clockSec + 1 };
        sendStateRef.current?.(next);
        return next;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [view, state.clockRunning]);

  useEffect(() => {
    setClockInput(formatClock(state.clockSec));
  }, [state.clockSec]);

  useEffect(() => {
    const room = joinRoom({ appId: 'svar-street-var-v4' }, roomCode);
    roomRef.current = room;
    setConnected(true);

    const stateAction = room.makeAction<BroadcastState>('varState');
    const camMetaAction = room.makeAction<{ code: string; name: string }>('camMeta');
    sendStateRef.current = stateAction.send;
    sendCamMetaRef.current = camMetaAction.send;

    stateAction.onMessage((incoming) => {
      setState(incoming);
    });

    camMetaAction.onMessage((meta, peerId) => {
      setCameras((prev) => {
        const next = prev.filter((c) => c.peerId !== peerId);
        next.push({
          peerId,
          code: meta.code || 'CAM',
          name: meta.name || 'Góc quay',
          updatedAt: Date.now(),
        });
        return next;
      });
    });

    room.onUserJoin((peerId) => {
      if (view === 'room') {
        stateAction.send(stateRef.current, peerId);
      }
      if (camMetaRef.current.live) {
        camMetaAction.send(
          { code: camMetaRef.current.code, name: camMetaRef.current.name },
          peerId
        );
        if (localStreamRef.current) {
          room.addStream(localStreamRef.current, peerId);
        }
      }
    });

    room.onUserLeave((peerId) => {
      remoteStreamsRef.current.delete(peerId);
      setCameras((prev) => prev.filter((c) => c.peerId !== peerId));
      setStreamTick((t) => t + 1);
    });

    room.onStream((stream, peerId) => {
      remoteStreamsRef.current.set(peerId, stream);
      setCameras((prev) => {
        if (prev.some((c) => c.peerId === peerId)) return prev;
        return [
          ...prev,
          { peerId, code: 'CAM', name: `Thiết bị ${peerId.slice(0, 4)}`, updatedAt: Date.now() },
        ];
      });
      setStreamTick((t) => t + 1);
    });

    return () => {
      remoteStreamsRef.current.clear();
      room.leave();
      roomRef.current = null;
      setConnected(false);
    };
  }, [roomCode, view]);

  const publishState = (updater: (prev: BroadcastState) => BroadcastState) => {
    setState((prev) => {
      const next = updater(prev);
      sendStateRef.current?.(next);
      return next;
    });
  };

  const toggleCamLive = async () => {
    if (camLive) {
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
      if (localCamVideoRef.current) localCamVideoRef.current.srcObject = null;
      setCamLive(false);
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
    sendCamMetaRef.current?.({ code: camCode, name: camName });
    roomRef.current?.addStream(stream);
  };

  useEffect(() => {
    void streamTick;
    if (state.replayMode !== 'LIVE') return;

    const mainStream = state.activeCamPeerId
      ? remoteStreamsRef.current.get(state.activeCamPeerId) ?? null
      : null;
    if (mainVideoRef.current && mainVideoRef.current.srcObject !== mainStream) {
      mainVideoRef.current.srcObject = mainStream;
      mainVideoRef.current.play().catch(() => {});
    }

    const altStream = state.altCamPeerId
      ? remoteStreamsRef.current.get(state.altCamPeerId) ?? null
      : null;
    if (altVideoRef.current && altVideoRef.current.srcObject !== altStream) {
      altVideoRef.current.srcObject = altStream;
      altVideoRef.current.play().catch(() => {});
    }
  }, [state.activeCamPeerId, state.altCamPeerId, state.replayMode, view, streamTick]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.floor(rect.width));
    canvas.height = Math.max(1, Math.floor(rect.height));

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (state.showGoalLineGuides) {
      ctx.save();
      ctx.setLineDash([7, 7]);
      ctx.strokeStyle = 'rgba(255, 212, 59, 0.38)';
      ctx.lineWidth = 1.5;
      for (const ratio of [0.18, 0.82]) {
        ctx.beginPath();
        ctx.moveTo(canvas.width * ratio, canvas.height * 0.25);
        ctx.lineTo(canvas.width * ratio * 0.86 + canvas.width * 0.07 * ratio, canvas.height * 0.96);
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
          ? '#ffd43b'
          : line.kind === 'attack'
          ? '#ff3b5c'
          : '#00e5b0';

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineWidth = line.kind === 'goalline' ? 4.5 : 3.5;
      ctx.strokeStyle = color;
      ctx.stroke();

      if (line.kind === 'goalline') {
        ctx.fillStyle = 'rgba(255, 212, 59, 0.92)';
        ctx.font = '800 11px Inter, sans-serif';
        ctx.fillText('GOAL LINE', (x1 + x2) / 2 + 6, (y1 + y2) / 2 - 6);
      }

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x1, y1, 5.5, 0, Math.PI * 2);
      ctx.arc(x2, y2, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (pendingPt) {
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(pendingPt.x * canvas.width, pendingPt.y * canvas.height, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }, [state.lines, state.showGoalLineGuides, pendingPt, state.zoom, state.pan, view]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (view !== 'room' || !drawEnabled) return;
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
    const vid = mainVideoRef.current;
    if (!vid || !vid.videoWidth) return;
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
      status: prev.status === 'IDLE' ? 'REVIEW' : prev.status,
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

  const addLog = () => {
    const activeCam = cameras.find((c) => c.peerId === state.activeCamPeerId);
    publishState((prev) => ({
      ...prev,
      logs: [
        {
          id: `${Date.now()}`,
          timeLabel: `${prev.halfLabel} ${formatClock(prev.clockSec)}`,
          status: prev.status,
          camCode: activeCam?.code ?? 'LIVE',
          note: noteInput.trim() || 'Kiểm tra tình huống VAR',
        },
        ...prev.logs,
      ],
    }));
    setNoteInput('');
  };

  const copyOutputLink = async () => {
    await navigator.clipboard.writeText(outputUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  const activeCamObj = cameras.find((c) => c.peerId === state.activeCamPeerId);
  const altCamObj = cameras.find((c) => c.peerId === state.altCamPeerId);

  const renderBroadcastStage = (isFullscreenOutput: boolean) => (
    <div
      className={`stage-wrap ${isFullscreenOutput ? 'fullscreen-output' : ''}`}
      style={{ '--accent': state.accentColor } as React.CSSProperties}
    >
      <div className={`broadcast-grid ${state.showSideStack ? '' : 'single-col'}`}>
        <div className="main-screen">
          {state.showScoreboard && (
            <div className="scoreboard">
              {state.logoDataUrl && (
                <img src={state.logoDataUrl} alt="Logo" className="scoreboard-logo" />
              )}
              <span>
                {state.halfLabel} {formatClock(state.clockSec)}
              </span>
              <span>{state.homeTeam}</span>
              <span className="score-pill">{state.homeScore}</span>
              <span>-</span>
              <span className="score-pill">{state.awayScore}</span>
              <span>{state.awayTeam}</span>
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
          ) : (
            <video
              ref={mainVideoRef}
              autoPlay
              playsInline
              muted
              className="media-layer"
              style={{
                transform: `scale(${state.zoom}) translate(${state.pan.x}%, ${state.pan.y}%)`,
              }}
            />
          )}

          <canvas ref={canvasRef} className="line-canvas" onClick={handleCanvasClick} />
        </div>

        {state.showSideStack && (
          <div className="side-stack">
            <div className="side-box">
              <video ref={altVideoRef} autoPlay playsInline muted className="media-layer" />
              <div className="side-footer">
                {altCamObj ? `${altCamObj.code} • ${altCamObj.name}` : 'GÓC PHỤ (CHƯA GÁN)'}
              </div>
            </div>

            <div className="side-box">
              <div style={{ padding: 10, overflowY: 'auto' }}>
                <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 6 }}>
                  {state.brandText} ROOM • {activeCamObj?.code ?? 'MAIN'}
                </div>
                {state.logs.slice(0, 4).map((item) => (
                  <div key={item.id} className="log-item" style={{ marginBottom: 5 }}>
                    <strong>{item.timeLabel}</strong> [{item.status}] — {item.note}
                  </div>
                ))}
                {state.logs.length === 0 && (
                  <div className="empty-note">Chưa có log quyết định nào.</div>
                )}
              </div>
              <div className="side-footer">{state.brandText} ROOM</div>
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
        <div style={{ position: 'fixed', top: 10, right: 10, zIndex: 50 }}>
          <button className="btn" onClick={() => setView('room')}>
            Đổi sang Phòng VAR
          </button>
        </div>
      </>
    );
  }

  if (view === 'cam') {
    return (
      <div className="cam-shell">
        <div className="card">
          <h3>Đăng ký & Phát góc Live — Phòng {roomCode}</h3>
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
              placeholder="Mã góc (CAM-1)"
            />
            <input
              className="input"
              value={camName}
              onChange={(e) => setCamName(e.target.value)}
              placeholder="Tên góc nhìn"
            />
          </div>
          <div className="row">
            <button className={`btn ${camLive ? 'danger' : 'active'}`} onClick={toggleCamLive}>
              {camLive ? 'Dừng phát Live' : 'Bật Camera & Phát Live'}
            </button>
            <button className="btn" onClick={() => setView('room')}>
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
          <span className="brand-badge">{connected ? 'P2P READY' : 'CONNECTING'}</span>
        </div>

        <div className="room-bar">
          <input
            className="input"
            style={{ width: 105 }}
            value={roomCode}
            onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
          />
          <button className="btn" onClick={copyOutputLink}>
            {copiedLink ? 'Đã copy Link Trình Chiếu' : 'Copy Link Trình Chiếu'}
          </button>
          <button className="btn active" onClick={() => setView('broadcast')}>
            Chuyển sang Màn Trình Chiếu
          </button>
          <button className="btn" onClick={() => setView('cam')}>
            Đăng ký Góc Live
          </button>
        </div>
      </header>

      {renderBroadcastStage(false)}

      <div className="line-taskbar">
        <span className="taskbar-label">Kẻ vạch</span>
        <button
          className={`btn ${drawEnabled ? 'active' : ''}`}
          onClick={() => {
            setDrawEnabled((v) => !v);
            setPendingPt(null);
          }}
        >
          {drawEnabled ? 'Đang bật' : 'Đã tắt'}
        </button>
        <button
          className={`btn gold ${drawEnabled && drawKind === 'goalline' ? 'active' : ''}`}
          onClick={() => {
            setDrawEnabled(true);
            setDrawKind('goalline');
          }}
        >
          Goal Line
        </button>
        <button
          className={`btn danger ${drawEnabled && drawKind === 'attack' ? 'active' : ''}`}
          onClick={() => {
            setDrawEnabled(true);
            setDrawKind('attack');
          }}
        >
          Line Đỏ
        </button>
        <button
          className={`btn ${drawEnabled && drawKind === 'defense' ? 'active' : ''}`}
          onClick={() => {
            setDrawEnabled(true);
            setDrawKind('defense');
          }}
        >
          Line Xanh
        </button>
        <button
          className="btn"
          onClick={() =>
            publishState((prev) => ({
              ...prev,
              showGoalLineGuides: !prev.showGoalLineGuides,
            }))
          }
        >
          {state.showGoalLineGuides ? 'Ẩn lưới' : 'Hiện lưới'}
        </button>
        <button className="btn" onClick={undoLastLine} disabled={state.lines.length === 0}>
          Hoàn tác
        </button>
        <button
          className="btn danger"
          onClick={() => {
            setPendingPt(null);
            publishState((prev) => ({ ...prev, lines: [] }));
          }}
        >
          Xóa hết
        </button>
        <button className="btn active" onClick={freezeCurrentFrame}>
          Đóng băng
        </button>
      </div>

      <section className="deck-grid">
        <div className="card">
          <h3>Góc nhìn đã đăng ký ({cameras.length})</h3>
          <div className="row">
            {cameras.map((cam) => (
              <button
                key={cam.peerId}
                className={`cam-chip ${state.activeCamPeerId === cam.peerId ? 'active' : ''}`}
                onClick={() =>
                  publishState((prev) => ({
                    ...prev,
                    activeCamPeerId: cam.peerId,
                    replayMode: 'LIVE',
                  }))
                }
              >
                MAIN: {cam.code} — {cam.name}
              </button>
            ))}
          </div>
          <div className="row">
            {cameras.map((cam) => (
              <button
                key={`alt-${cam.peerId}`}
                className={`cam-chip ${state.altCamPeerId === cam.peerId ? 'active' : ''}`}
                onClick={() =>
                  publishState((prev) => ({ ...prev, altCamPeerId: cam.peerId }))
                }
              >
                ALT: {cam.code}
              </button>
            ))}
          </div>
          <div className="empty-note">Link góc live: {camUrl}</div>
        </div>

        <div className="card">
          <h3>Soi pha & Zoom</h3>
          <div className="row">
            <button className="btn active" onClick={freezeCurrentFrame}>
              Đóng băng khung hình
            </button>
            <button
              className="btn"
              onClick={() => publishState((prev) => ({ ...prev, replayMode: 'LIVE' }))}
            >
              Về Live
            </button>
          </div>
          <div className="row">
            <label style={{ fontSize: 12 }}>Zoom: {state.zoom.toFixed(1)}x</label>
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
          <h3>Tùy chỉnh Trận đấu, Thời gian & Logo</h3>
          <div className="row">
            <input
              className="input"
              style={{ flex: 1 }}
              value={state.matchTitle}
              onChange={(e) => publishState((prev) => ({ ...prev, matchTitle: e.target.value }))}
              placeholder="Tên trận / giải đấu"
            />
            <input
              className="input"
              style={{ width: 84 }}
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
              style={{ width: 76 }}
              value={clockInput}
              onChange={(e) => setClockInput(e.target.value)}
            />
            <button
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
              className={`btn ${state.clockRunning ? 'danger' : 'active'}`}
              onClick={() =>
                publishState((prev) => ({ ...prev, clockRunning: !prev.clockRunning }))
              }
            >
              {state.clockRunning ? 'Dừng giờ' : 'Chạy giờ'}
            </button>
          </div>
          <div className="row">
            <input
              className="input"
              style={{ width: 78 }}
              value={state.homeTeam}
              onChange={(e) => publishState((prev) => ({ ...prev, homeTeam: e.target.value }))}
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
              style={{ width: 78 }}
              value={state.awayTeam}
              onChange={(e) => publishState((prev) => ({ ...prev, awayTeam: e.target.value }))}
            />
            <input
              type="color"
              value={state.accentColor}
              onChange={(e) => publishState((prev) => ({ ...prev, accentColor: e.target.value }))}
              title="Màu viền trình chiếu"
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
                className="btn danger"
                onClick={() => publishState((prev) => ({ ...prev, logoDataUrl: null }))}
              >
                Xóa Logo
              </button>
            )}
          </div>
        </div>

        <div className="card">
          <h3>Điều chỉnh Màn Trình Chiếu & Log VAR</h3>
          <div className="row">
            <button
              className="btn"
              onClick={() =>
                publishState((prev) => ({ ...prev, showScoreboard: !prev.showScoreboard }))
              }
            >
              {state.showScoreboard ? 'Ẩn Tỉ số' : 'Hiện Tỉ số'}
            </button>
            <button
              className="btn"
              onClick={() =>
                publishState((prev) => ({ ...prev, showSideStack: !prev.showSideStack }))
              }
            >
              {state.showSideStack ? 'Ẩn Cột phụ' : 'Hiện Cột phụ'}
            </button>
            <button
              className="btn"
              onClick={() =>
                publishState((prev) => ({ ...prev, showBanner: !prev.showBanner }))
              }
            >
              {state.showBanner ? 'Ẩn Banner' : 'Hiện Banner'}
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
              placeholder="Ghi chú quyết định..."
            />
            <button className="btn active" onClick={addLog}>
              Lưu Log
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
