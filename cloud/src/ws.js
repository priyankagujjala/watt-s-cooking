import { WebSocketServer, WebSocket } from 'ws';

/**
 * Create a WebSocket hub mounted at `/ws` for pushing live telemetry,
 * relay events, status updates, and KPI snapshots to dashboard clients.
 */
export function createWsHub(server, log) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (socket) => {
    log?.debug('WebSocket client connected', { clients: wss.clients.size });
    socket.on('error', (err) => {
      log?.warn('WebSocket client error', { error: err });
    });
  });

  function broadcast(type, data) {
    const frame = JSON.stringify({
      type,
      ts: new Date().toISOString(),
      data,
    });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(frame);
      }
    }
  }

  return {
    wss,
    broadcast,
    close: () =>
      new Promise((resolve) => {
        wss.close(() => resolve());
      }),
  };
}
