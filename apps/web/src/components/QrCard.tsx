import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { Button } from "./Button.js";
import { Card } from "./Card.js";
import { CountdownRing } from "./CountdownRing.js";
import { Icon } from "./Icon.js";

function formatSecs(secs: number): string {
  if (secs <= 0) return "Expired";
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${String(s).padStart(2, "0")}s left`;
}

export function QrCard({
  token,
  expiresAt,
  graceMinutes = 15,
  countdownLabel,
}: {
  token: string;
  expiresAt: string;
  graceMinutes?: number;
  countdownLabel?: string;
}) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showFallbackCopy, setShowFallbackCopy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const fallbackInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void QRCode.toDataURL(token, { width: 240, margin: 1 }).then((url) => {
      if (active) setDataUrl(url);
    });
    return () => {
      active = false;
    };
  }, [token]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const remainingSeconds = Math.max(
    0,
    Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000),
  );
  const displayLabel = countdownLabel ?? formatSecs(remainingSeconds);

  async function handleCopy() {
    setCopied(false);
    try {
      if (
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        await navigator.clipboard.writeText(token);
        setCopied(true);
        return;
      }
    } catch {
      // Fallback below
    }
    setShowFallbackCopy(true);
    window.setTimeout(() => {
      fallbackInputRef.current?.select();
    }, 0);
  }

  return (
    <Card className="cd-stack">
      <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
        <h2>Show this code at pickup</h2>
        <CountdownRing
          remainingSeconds={remainingSeconds}
          totalSeconds={graceMinutes * 60}
          label={displayLabel}
        />
      </div>

      <div className="cd-qr-box">
        {dataUrl ? (
          <img
            src={dataUrl}
            alt="Pickup verification QR code"
            className="cd-qr-image"
          />
        ) : (
          <div
            className="cd-qr-image"
            style={{ display: "grid", placeItems: "center" }}
          >
            <span className="cd-muted">Generating code…</span>
          </div>
        )}
        <p className="cd-muted" style={{ textAlign: "center" }}>
          This pickup pass is single-use and expires after your pickup grace
          window.
        </p>
      </div>

      <Button variant="secondary" onClick={handleCopy}>
        <Icon name={copied ? "check" : "copy"} size={16} />
        <span>{copied ? "Code copied" : "Copy pickup code"}</span>
      </Button>

      {showFallbackCopy ? (
        <div className="cd-field">
          <label className="cd-label" htmlFor="qr-copy-fallback">
            Select and copy your pickup code
          </label>
          <input
            ref={fallbackInputRef}
            id="qr-copy-fallback"
            className="cd-input cd-mono"
            readOnly
            value={token}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      ) : null}
    </Card>
  );
}
