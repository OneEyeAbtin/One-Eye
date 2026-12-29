import type { LogEntry, TelemetrySnapshot } from '../types/cockpit';

function wsBaseUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}`;
}

export class CockpitWsClient {
  private telWs: WebSocket | null = null;
  private logWs: WebSocket | null = null;
  private telRetry = 0;
  private logRetry = 0;
  private telTimer: number | null = null;
  private logTimer: number | null = null;
  private disposed = false;

  constructor(
    private readonly onTelemetry: (snap: TelemetrySnapshot) => void,
    private readonly onLog: (entry: LogEntry) => void,
    private readonly onConnectionChange: (connected: boolean) => void,
  ) {}

  connect(): void {
    this.disposed = false;
    this.connectTelemetry();
    this.connectLogs();
    document.addEventListener('visibilitychange', this.handleVisibility);
  }

  dispose(): void {
    this.disposed = true;
    document.removeEventListener('visibilitychange', this.handleVisibility);
    if (this.telTimer !== null) window.clearTimeout(this.telTimer);
    if (this.logTimer !== null) window.clearTimeout(this.logTimer);
    this.telWs?.close();
    this.logWs?.close();
    this.telWs = null;
    this.logWs = null;
  }

  private handleVisibility = (): void => {
    const visible = document.visibilityState === 'visible';
    if (this.telWs && this.telWs.readyState === WebSocket.OPEN) {
      try {
        this.telWs.send(JSON.stringify({ type: 'visibility', visible }));
      } catch {
        // ignore closed socket race
      }
    }
  };

  private connectTelemetry(): void {
    if (this.disposed) return;
    try {
      const ws = new WebSocket(`${wsBaseUrl()}/ws/telemetry`);
      this.telWs = ws;

      ws.onopen = () => {
        this.telRetry = 0;
        this.onConnectionChange(true);
        this.handleVisibility();
      };

      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(String(ev.data)) as TelemetrySnapshot;
          if (data && data.gpu && data.host && data.engine) {
            this.onTelemetry(data);
          }
        } catch {
          // ignore malformed payload
        }
      };

      ws.onclose = () => {
        this.onConnectionChange(false);
        this.telWs = null;
        if (this.disposed) return;
        const delay = Math.min(1000 * Math.pow(1.6, this.telRetry++), 6000);
        this.telTimer = window.setTimeout(() => this.connectTelemetry(), delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    } catch {
      this.onConnectionChange(false);
      if (!this.disposed) {
        this.telTimer = window.setTimeout(() => this.connectTelemetry(), 2000);
      }
    }
  }

  private connectLogs(): void {
    if (this.disposed) return;
    try {
      const ws = new WebSocket(`${wsBaseUrl()}/ws/logs`);
      this.logWs = ws;

      ws.onopen = () => {
        this.logRetry = 0;
      };

      ws.onmessage = (ev) => {
        try {
          const payload = JSON.parse(String(ev.data));
          if (Array.isArray(payload)) {
            payload.forEach((item) => this.onLog(item as LogEntry));
          } else if (payload && typeof payload.raw === 'string') {
            this.onLog(payload as LogEntry);
          }
        } catch {
          // ignore malformed line
        }
      };

      ws.onclose = () => {
        this.logWs = null;
        if (this.disposed) return;
        const delay = Math.min(1000 * Math.pow(1.6, this.logRetry++), 6000);
        this.logTimer = window.setTimeout(() => this.connectLogs(), delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    } catch {
      if (!this.disposed) {
        this.logTimer = window.setTimeout(() => this.connectLogs(), 2500);
      }
    }
  }
}
