import { useEffect, useRef, useState } from "react";
import { useLiveSession } from "../hooks/useLiveSession.js";
import { useSessionSaver } from "../hooks/useSessionSaver.js";
import { authEnabled } from "../lib/supabase.js";
import Brand from "./Brand.jsx";
import TranscriptFeed from "./TranscriptFeed.jsx";
import SessionRecap from "./SessionRecap.jsx";
import TelemetryPanel from "./TelemetryPanel.jsx";

/** What each state of a live session says to the learner. */
const SESSION_HINTS = {
  idle: "Not connected",
  connecting: "Connecting…",
  reconnecting: "Reconnecting…",
  listening: "Listening. Go ahead and talk",
  speaking: "They're talking. Interrupt whenever you like",
  interrupted: "Go on, they're listening",
  ended: "Conversation ended",
  error: "Connection lost",
};

const CONTROL_FLASH = {
  slow_down: "Asked the AI to slow down",
  explain: "Asked the AI to rephrase that",
  set_proficiency: "Level updated",
};

const CONTROL_FLASH_MS = 3000;

export default function LiveSession({
  persona,
  scenarioLabel,
  proficiencyLevels,
  initialProficiency,
  onProficiencyChange,
  onExit,
}) {
  const {
    status,
    transcript,
    errorMessage,
    noticeMessage,
    micLevel,
    aiSpeaking,
    interrupted,
    telemetry,
    closeInfo,
    sessionId,
    reconnectAttempt,
    lastControl,
    start,
    stop,
    reconnect,
    sendControl,
  } = useLiveSession();

  const [proficiency, setProficiency] = useState(initialProficiency);
  const [reviewing, setReviewing] = useState(false);
  const [flash, setFlash] = useState(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (!startedRef.current) {
      startedRef.current = true;
      start({
        language: persona.language,
        dialect: persona.dialect,
        scenario: persona.scenario,
        proficiency: initialProficiency,
        customScenario: persona.customScenario ?? null,
      });
    }
    // The hook also tears itself down on unmount; this keeps the explicit
    // stop() so the server gets a clean {type:"stop"} on a normal exit.
    return () => stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Confirm a control action briefly — the AI's response to "slow down" only
  // shows up on its next turn, so without this the button feels inert.
  useEffect(() => {
    if (!lastControl) return undefined;
    setFlash(CONTROL_FLASH[lastControl.action] || "Updated");
    const timer = setTimeout(() => setFlash(null), CONTROL_FLASH_MS);
    return () => clearTimeout(timer);
  }, [lastControl]);

  const isListening = status === "listening";
  const userActive = isListening && !aiSpeaking && micLevel > 0.06;

  // One derived state, so the meter and the status line can't disagree.
  const sessionState = !isListening
    ? status
    : interrupted
    ? "interrupted"
    : aiSpeaking
    ? "speaking"
    : "listening";
  const statusHint =
    sessionState === "reconnecting" && reconnectAttempt > 0
      ? `Reconnecting… (attempt ${reconnectAttempt})`
      : SESSION_HINTS[sessionState] ?? SESSION_HINTS.idle;

  const proficiencyLabel =
    proficiencyLevels.find((level) => level.id === proficiency)?.label ?? "";

  const meta = {
    languageName: persona.languageName,
    dialectLabel: persona.dialectLabel,
    scenarioLabel,
    proficiencyLabel,
  };
  const saver = useSessionSaver(authEnabled, transcript, meta);

  function changeProficiency(levelId) {
    setProficiency(levelId);
    // Lift it up too, so the next session starts at the level they settled on.
    onProficiencyChange?.(levelId);
    sendControl("set_proficiency", levelId);
  }

  function endAndReview() {
    stop();
    setReviewing(true);
  }

  if (reviewing) {
    return (
      <SessionRecap
        transcript={transcript}
        meta={meta}
        saver={saver}
        onBack={onExit}
        onRestart={() => window.location.reload()}
      />
    );
  }

  return (
    <div className="session-shell">
      <header className="session-topbar">
        <Brand />
        <p className="session-context">
          <strong>{scenarioLabel}</strong>
          <span>
            {persona.dialectLabel} {persona.languageName}
          </span>
        </p>
        <div className="session-actions">
          <button
            className="button button-quiet end-session-button"
            onClick={() => {
              stop();
              onExit();
            }}
          >
            Leave
          </button>
          <button className="button button-primary review-session-button" onClick={endAndReview}>
            End and review
          </button>
        </div>
      </header>

      <div className="session-body">
        {status === "error" && (
          <div className="banner banner-error" role="alert">
            <span>{errorMessage || "The connection dropped."}</span>
            <button className="button button-plain" onClick={reconnect}>
              Reconnect
            </button>
          </div>
        )}

        {status === "ended" && noticeMessage && (
          <div className="banner" role="status">
            <span>{noticeMessage}</span>
            <button className="button button-plain" onClick={endAndReview}>
              Review this session
            </button>
          </div>
        )}

        <TranscriptFeed transcript={transcript} />

        <TelemetryPanel
          telemetry={telemetry}
          sessionId={sessionId}
          closeInfo={closeInfo}
          status={status}
        />
      </div>

      <div className="session-dock">
        <VoiceStatus
          userActive={userActive}
          micLevel={micLevel}
          sessionState={sessionState}
          statusHint={statusHint}
        />
        <SessionControls
          levels={proficiencyLevels}
          proficiency={proficiency}
          enabled={isListening}
          flash={flash}
          onProficiencyChange={changeProficiency}
          onSlowDown={() => sendControl("slow_down")}
          onExplain={() => sendControl("explain")}
        />
      </div>
    </div>
  );
}

/**
 * Live pacing controls. Each action is sent over the open WebSocket and
 * delivered to the model as an out-of-character instruction, so it changes how
 * the AI speaks from its next turn without restarting the conversation.
 */
function SessionControls({
  levels,
  proficiency,
  enabled,
  flash,
  onProficiencyChange,
  onSlowDown,
  onExplain,
}) {
  return (
    <div className="session-controls">
      <div className="session-controls-group">
        <span className="session-controls-label">Level</span>
        <div className="level-switch">
          {levels.map((level) => (
            <button
              key={level.id}
              type="button"
              className={`level-switch-option${
                level.id === proficiency ? " level-switch-option-active" : ""
              }`}
              aria-pressed={level.id === proficiency}
              disabled={!enabled}
              title={level.description}
              onClick={() => onProficiencyChange(level.id)}
            >
              {level.label}
            </button>
          ))}
        </div>
      </div>

      <div className="session-controls-group">
        <button className="pacing-button" disabled={!enabled} onClick={onSlowDown}>
          Slow down
        </button>
        <button className="pacing-button" disabled={!enabled} onClick={onExplain}>
          Explain that
        </button>
      </div>

      <span className={`control-flash${flash ? " control-flash-visible" : ""}`} role="status">
        {flash || ""}
      </span>
    </div>
  );
}

const BAR_COUNT = 28;

// Fixed per-bar weights give the meter an organic, mid-heavy shape rather than
// identical bars. They're deterministic on purpose: every movement you see
// comes from the real input level, not from a decorative animation.
const BAR_WEIGHTS = Array.from({ length: BAR_COUNT }, (_, i) => {
  const t = i / (BAR_COUNT - 1);
  const envelope = Math.sin(Math.PI * t); // taper towards both ends
  const texture = 0.78 + 0.22 * Math.sin(i * 2.7);
  return 0.25 + 0.75 * envelope * texture;
});
const BAR_REST = 0.12;

/** What the app is doing, and proof that it can hear you. */
function VoiceStatus({ userActive, micLevel, sessionState, statusHint }) {
  // The mic stays open while the AI talks (that's what lets you interrupt), so
  // the meter is live in all three connected states.
  const micLive =
    sessionState === "listening" || sessionState === "speaking" || sessionState === "interrupted";
  const level = micLive ? Math.min(1, micLevel) : 0;

  return (
    <div className={`voice voice-${sessionState}`}>
      <div className={`voice-meter${userActive ? " voice-meter-hot" : ""}`} aria-hidden="true">
        {BAR_WEIGHTS.map((weight, i) => (
          <span key={i} style={{ transform: `scaleY(${BAR_REST + level * weight * (1 - BAR_REST)})` }} />
        ))}
      </div>
      <p className="voice-hint" role="status">
        {statusHint}
      </p>
    </div>
  );
}
