export type ViewMode = 'room' | 'broadcast' | 'cam';

export type VarStatus =
  | 'IDLE'
  | 'CHECKING'
  | 'REVIEW'
  | 'OFFSIDE'
  | 'PENALTY'
  | 'HANDBALL'
  | 'FOUL'
  | 'NO FOUL'
  | 'GOAL CONFIRMED'
  | 'GOAL LINE CHECK'
  | 'MISTAKEN IDENTITY';

export type LineKind = 'attack' | 'defense' | 'goalline';

export interface Point {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface VarLine {
  id: string;
  kind: LineKind;
  a: Point;
  b: Point;
}

export interface CameraSource {
  peerId: string;
  code: string;
  name: string;
  updatedAt: number;
}

export interface VarLogItem {
  id: string;
  timeLabel: string;
  status: VarStatus;
  camCode: string;
  note: string;
}

export interface BroadcastState {
  roomCode: string;
  matchTitle: string;
  clockSec: number;
  clockRunning: boolean;
  halfLabel: 'H1' | 'H2' | 'ET' | 'FT';
  logoDataUrl: string | null;
  brandText: string;
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  status: VarStatus;
  activeCamPeerId: string | null;
  altCamPeerId: string | null;
  replayMode: 'LIVE' | 'FROZEN';
  replayDataUrl: string | null;
  zoom: number;
  pan: Point;
  showScoreboard: boolean;
  showBanner: boolean;
  showSideStack: boolean;
  showGoalLineGuides: boolean;
  accentColor: string;
  lines: VarLine[];
  logs: VarLogItem[];
}
