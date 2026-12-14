import { useEffect, useState } from "react";
import {
  arriveRiderGroup,
  fetchRiderGroups,
  type RiderGroupSummaryDto,
} from "../../lib/api.js";
import {
  usePollingRefetch,
  useRealtimeConnectionState,
} from "../../lib/hooks.js";

export function RiderPage() {
  const [groups, setGroups] = useState<RiderGroupSummaryDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connectionState = useRealtimeConnectionState();

  async function reload() {
    const loaded = await fetchRiderGroups();
    setGroups(loaded);
  }

  usePollingRefetch(connectionState === "polling", reload);

  useEffect(() => {
    let active = true;
    void fetchRiderGroups()
      .then((loaded) => {
        if (active) {
          setGroups(loaded);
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

  async function handleArrive(groupId: string) {
    setError(null);
    setMessage(null);
    try {
      const res = await arriveRiderGroup(groupId);
      setMessage(
        `Marked ${res.transitioned} order(s) AT_HUB for group ${groupId}.`,
      );
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Arrival update failed");
    }
  }

  return (
    <section className="card stack">
      <h1>Rider Groups</h1>
      {message ? <div className="success">{message}</div> : null}
      {error ? <div className="error">{error}</div> : null}
      {loading ? (
        <p className="muted">Loading assigned groups...</p>
      ) : groups.length === 0 ? (
        <p className="muted">No groups assigned to this rider yet.</p>
      ) : (
        <ul className="list">
          {groups.map((group) => (
            <li key={group.id} className="list-item">
              <div>
                <strong>{group.id}</strong>{" "}
                <span className="badge">{group.status}</span>
                <div className="muted">
                  Hub {group.hubId} • Slot {group.slotId} • Your orders:{" "}
                  {group.riderOrderCount} (pending arrival:{" "}
                  {group.pendingArrivalCount})
                </div>
              </div>
              <button
                type="button"
                disabled={group.pendingArrivalCount === 0}
                onClick={() => void handleArrive(group.id)}
              >
                Arrived at hub
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
