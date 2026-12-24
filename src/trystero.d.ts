declare module 'trystero/torrent' {
  export interface Room {
    makeAction: <T = unknown>(
      namespace: string
    ) => [
      (data: T, targetPeers?: string | string[]) => void,
      (callback: (data: T, peerId: string) => void) => void
    ];
    onPeerJoin: (callback: (peerId: string) => void) => void;
    onPeerLeave: (callback: (peerId: string) => void) => void;
    onPeerStream: (callback: (stream: MediaStream, peerId: string) => void) => void;
    addStream: (stream: MediaStream, targetPeers?: string | string[]) => void;
    leave: () => void;
  }

  export function joinRoom(
    config: { appId: string; password?: string; relayUrls?: string[] },
    roomId: string
  ): Room;
}
