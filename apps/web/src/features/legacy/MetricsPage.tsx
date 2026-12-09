import { type FormEvent, useEffect, useState } from "react";
import { FEEDBACK_TAGS, METRIC_TYPES } from "@campus-drop/shared";
import {
  ApiClientError,
  fetchMetricsSummary,
  type MetricsSummary,
} from "../../lib/api.js";

export function MetricsPage() {
  const [fromInput, setFromInput] = useState("");
  const [toInput, setToInput] = useState("");
  const [summary, setSummary] = useState<MetricsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadSummary(fromVal: string, toVal: string) {
    setLoading(true);
    setError(null);
    try {
      const query: { from?: string; to?: string } = {};
      if (fromVal.trim()) {
        query.from = new Date(fromVal.trim()).toISOString();
      }
      if (toVal.trim()) {
        query.to = new Date(toVal.trim()).toISOString();
      }
      const data = await fetchMetricsSummary(query);
      setSummary(data);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(`${err.code}: ${err.message}`);
      } else {
        setError(err instanceof Error ? err.message : "Failed to load metrics");
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadSummary("", "");
  }, []);

  function handleFilterSubmit(e: FormEvent) {
    e.preventDefault();
    void loadSummary(fromInput, toInput);
  }

  return (
    <div className="stack">
      <section className="card stack">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h1>Metrics Summary</h1>
          <button
            type="button"
            className="secondary"
            onClick={() => void loadSummary(fromInput, toInput)}
          >
            Refresh
          </button>
        </div>
        <form className="row" onSubmit={handleFilterSubmit}>
          <div className="field">
            <label htmlFor="metricsFrom">From (ISO or YYYY-MM-DDTHH:MM)</label>
            <input
              id="metricsFrom"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
              placeholder="2026-12-06T00:00:00.000Z"
            />
          </div>
          <div className="field">
            <label htmlFor="metricsTo">To (ISO or YYYY-MM-DDTHH:MM)</label>
            <input
              id="metricsTo"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
              placeholder="2026-12-07T23:59:59.000Z"
            />
          </div>
          <button type="submit">Apply filter</button>
        </form>
        {error ? <div className="error">{error}</div> : null}
      </section>

      {loading ? (
        <section className="card">
          <p className="muted">Loading metrics summary...</p>
        </section>
      ) : summary ? (
        <>
          <section className="card stack">
            <h2>Core Aggregates</h2>
            <table className="table">
              <thead>
                <tr>
                  <th>Metric</th>
                  <th>Value</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Pickup Success Rate</td>
                  <td>
                    {summary.pickupSuccessRate === null
                      ? "N/A"
                      : `${(summary.pickupSuccessRate * 100).toFixed(1)}%`}
                  </td>
                </tr>
                <tr>
                  <td>Redirects Saved</td>
                  <td>{summary.redirectSaved}</td>
                </tr>
                <tr>
                  <td>Average Rider Wait (s)</td>
                  <td>
                    {summary.avgRiderWaitSeconds === null
                      ? "N/A"
                      : summary.avgRiderWaitSeconds.toFixed(2)}
                  </td>
                </tr>
                <tr>
                  <td>Door Equivalent Stops</td>
                  <td>{summary.doorEquivalentStops}</td>
                </tr>
              </tbody>
            </table>
          </section>

          <section className="card stack">
            <h2>Event Counts</h2>
            <table className="table">
              <thead>
                <tr>
                  <th>Event Type</th>
                  <th>Count</th>
                </tr>
              </thead>
              <tbody>
                {METRIC_TYPES.map((metricType) => (
                  <tr key={metricType}>
                    <td>{metricType}</td>
                    <td>{summary.counts[metricType]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card stack">
            <h2>Feedback Summary</h2>
            <p className="muted">
              Count: <strong>{summary.feedback.count}</strong> • Average:{" "}
              <strong>
                {summary.feedback.average === null
                  ? "N/A"
                  : summary.feedback.average.toFixed(2)}
              </strong>
            </p>
            <table className="table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Count</th>
                </tr>
              </thead>
              <tbody>
                {(["1", "2", "3", "4", "5"] as const).map((star) => (
                  <tr key={star}>
                    <td>Rating {star}</td>
                    <td>{summary.feedback.byRating[star]}</td>
                  </tr>
                ))}
                {FEEDBACK_TAGS.map((feedbackTag) => (
                  <tr key={feedbackTag}>
                    <td>Tag: {feedbackTag}</td>
                    <td>{summary.feedback.byTag[feedbackTag]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : null}
    </div>
  );
}
