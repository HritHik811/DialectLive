import { useState } from "react";

const WS_STATE_LABEL = {
  none: "not opened",
  connecting: "connecting",
  open: "open",
  closing: "closing",
  closed: "closed",
};

function formatMs(value) {
  if (value === null || value === undefined) return "—";
  return `${Math.round(value)} ms`;
}

/**
 * Collapsible diagnostics for the live session: socket state, response
 * latency, barge-in count and audio throughput in both directions.
 *
 * Collapsed by default — it's for debugging a bad connection or demoing how
 * the pipeline behaves, not part of the practice UI.
 */
export default function TelemetryPanel({ telemetry, sessionId, closeInfo, status }) {
  const [open, setOpen] = useState(false);

  return (
    <div className={`telemetry${open ? " telemetry-open" : ""}`}>
      <button
        type="button"
        className="telemetry-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className={`telemetry-dot telemetry-dot-${telemetry.wsState}`} />
        Connection details
        <span className="telemetry-toggle-hint">
          {WS_STATE_LABEL[telemetry.wsState] || telemetry.wsState}
          {telemetry.lastTurnLatencyMs !== null
            ? `, last reply ${formatMs(telemetry.lastTurnLatencyMs)}`
            : ""}
        </span>
      </button>

      {open && (
        <dl className="telemetry-grid">
          <Row label="Session" value={sessionId || "—"} mono />
          <Row label="Status" value={status} mono />
          <Row
            label="WebSocket"
            value={WS_STATE_LABEL[telemetry.wsState] || telemetry.wsState}
            mono
          />
          <Row
            label="Close code"
            value={closeInfo ? `${closeInfo.code}${closeInfo.reason ? ` · ${closeInfo.reason}` : ""}` : "—"}
            mono
          />
          <Row label="Turns" value={telemetry.turns} mono />
          <Row label="Barge-ins" value={telemetry.bargeIns} mono />
          <Row label="Last reply latency" value={formatMs(telemetry.lastTurnLatencyMs)} mono />
          <Row label="Avg reply latency" value={formatMs(telemetry.avgTurnLatencyMs)} mono />
          <Row label="Mic chunks sent" value={`${telemetry.chunksIn} @ 16 kHz`} mono />
          <Row label="Audio chunks in" value={`${telemetry.chunksOut} @ 24 kHz`} mono />
        </dl>
      )}
    </div>
  );
}

function Row({ label, value, mono }) {
  return (
    <div className="telemetry-row">
      <dt className="telemetry-key">{label}</dt>
      <dd className={`telemetry-value${mono ? " telemetry-value-mono" : ""}`}>{value}</dd>
    </div>
  );
}
