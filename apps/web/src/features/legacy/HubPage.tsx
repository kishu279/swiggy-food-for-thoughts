import { type FormEvent, useEffect, useState } from "react";
import {
  advanceDemoClock,
  fetchHealth,
  fetchHubOrders,
  markHubOrderReady,
  type OrderDto,
  scanHubToken,
  triggerDemoRiskTick,
} from "../../lib/api.js";
import {
  usePollingRefetch,
  useRealtimeConnectionState,
} from "../../lib/hooks.js";

export function HubPage() {
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [tokenInput, setTokenInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [demoControls, setDemoControls] = useState(false);
  const [demoStatus, setDemoStatus] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connectionState = useRealtimeConnectionState();

  async function reload() {
    const loaded = await fetchHubOrders();
    setOrders(loaded);
  }

  usePollingRefetch(connectionState === "polling", reload);

  useEffect(() => {
    let active = true;
    void Promise.all([fetchHubOrders(), fetchHealth()])
      .then(([loaded, health]) => {
        if (active) {
          setOrders(loaded);
          setDemoControls(health.demoControls);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Failed to load");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleAdvanceClock() {
    setError(null);
    setDemoStatus(null);
    try {
      const res = await advanceDemoClock(10);
      setDemoStatus(`Clock advanced to ${res.now}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to advance clock");
    }
  }

  async function handleRunRiskTick() {
    setError(null);
    setDemoStatus(null);
    try {
      const res = await triggerDemoRiskTick();
      setDemoStatus(
        `Risk tick: redirected=${res.redirectedCount}, warned=${res.warnedCount}, failed=${res.failedCount}`,
      );
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run risk tick");
    }
  }

  async function handleMarkReady(orderId: string) {
    setError(null);
    setScanResult(null);
    try {
      await markHubOrderReady(orderId);
      setScanResult(`Order ${orderId} marked READY.`);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to mark ready");
    }
  }

  async function handleScan(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setScanResult(null);
    try {
      const pickedUp = await scanHubToken(tokenInput.trim());
      setScanResult(`Picked up: ${pickedUp.id}`);
      setTokenInput("");
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Scan failed");
    }
  }

  const secureContextOk =
    typeof window !== "undefined" &&
    (window.isSecureContext ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1");

  return (
    <div className="stack">
      <section className="card stack">
        <h1>Hub Pickup Scan</h1>
        <p className="muted">
          Paste a student&apos;s signed pickup token below.
          {secureContextOk
            ? " Camera scanning is not enabled in this build (paste-token mode)."
            : " Camera scanning requires localhost or HTTPS."}
        </p>
        {scanResult ? <div className="success">{scanResult}</div> : null}
        {error ? <div className="error">{error}</div> : null}
        <form className="stack" onSubmit={(e) => void handleScan(e)}>
          <div className="field">
            <label htmlFor="scanToken">Pickup Token</label>
            <input
              id="scanToken"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Paste signed token..."
            />
          </div>
          <div className="row">
            <button type="submit">Verify &amp; Pick Up</button>
          </div>
        </form>
      </section>

      <section className="card stack">
        <h2>Hub Orders (REDIRECTED / AT_HUB / READY)</h2>
        {loading ? (
          <p className="muted">Loading hub orders...</p>
        ) : orders.length === 0 ? (
          <p className="muted">No REDIRECTED, AT_HUB, or READY orders.</p>
        ) : (
          <ul className="list">
            {orders.map((order) => (
              <li key={order.id} className="list-item">
                <div>
                  <strong>{order.id}</strong>{" "}
                  <span className="badge">{order.status}</span>
                  <div className="muted">
                    Student {order.studentId} • Hub {order.hubId} • Slot{" "}
                    {order.slotId}
                  </div>
                </div>
                {order.status === "AT_HUB" ? (
                  <button
                    type="button"
                    onClick={() => void handleMarkReady(order.id)}
                  >
                    Mark ready
                  </button>
                ) : order.status === "REDIRECTED" ? (
                  <span className="badge">Awaiting rider arrival</span>
                ) : (
                  <span className="badge">Awaiting pickup</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {demoControls ? (
        <section className="card stack">
          <h2>Demo Controls</h2>
          {demoStatus ? <div className="notice">{demoStatus}</div> : null}
          <div className="row">
            <button
              type="button"
              className="secondary"
              onClick={() => void handleAdvanceClock()}
            >
              Advance 10 min
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => void handleRunRiskTick()}
            >
              Run risk tick
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
