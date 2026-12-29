import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import SessionRecap from "./SessionRecap.jsx";
import {
  commonMistakes,
  deleteAccount,
  deleteSession,
  listSessions,
  loadSession,
} from "../lib/history.js";

// Only someone with no history sees the figure, so only they download it.
const Drawer = lazy(() =>
  import("@lucasmarkes/hairline/react").then((figures) => ({ default: figures.Drawer }))
);

const when = (iso) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function History({ onBack, onPractise }) {
  const [sessions, setSessions] = useState(null);
  const [mistakes, setMistakes] = useState([]);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(null); // a session id, or "account"

  const refresh = useCallback(async () => {
    setError("");
    try {
      const [rows, common] = await Promise.all([listSessions(), commonMistakes()]);
      setSessions(rows);
      setMistakes(common);
    } catch {
      setError("Couldn't load your history. Check your connection and try again.");
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function attempt(action, message) {
    setError("");
    try {
      await action();
    } catch {
      setError(message);
    }
    setConfirming(null);
  }

  if (open) {
    return (
      <SessionRecap
        transcript={open.transcript}
        meta={{
          languageName: open.language,
          dialectLabel: open.dialect,
          scenarioLabel: open.scenario,
          proficiencyLabel: open.proficiency,
        }}
        backLabel="Back to history"
        onBack={() => setOpen(null)}
        onRestart={onPractise}
      />
    );
  }

  return (
    <div className="panel">
      <button className="back-link" onClick={onBack}>
        Back
      </button>
      <h1>Your practice</h1>

      {error && (
        <div className="config-banner">
          <span>{error}</span>
          <button className="config-banner-retry" onClick={refresh}>
            Retry
          </button>
        </div>
      )}

      {!sessions && !error && <div className="config-loading">Loading your history…</div>}

      {sessions?.length === 0 && (
        <div className="history-empty">
          <div className="history-figure" aria-hidden="true">
            <Suspense fallback={null}>
              <Drawer />
            </Suspense>
          </div>
          <div>
            <h2>Nothing here yet</h2>
            <p>Your conversations and corrections are filed here as you practise.</p>
            <button className="button button-primary" onClick={onPractise}>
              Start talking
            </button>
          </div>
        </div>
      )}

      {mistakes.length > 0 && (
        <section className="recap-section">
          <h2 className="recap-section-title">Your most common mistakes</h2>
          <div className="history-mistakes">
            {mistakes.map((m) => (
              <span key={m.category} className="history-mistake">
                {m.label} <strong>{m.count}</strong>
              </span>
            ))}
          </div>
        </section>
      )}

      {sessions?.length > 0 && (
        <ul className="history-list">
          {sessions.map((s) => (
            <li key={s.id} className="history-item">
              <button
                className="history-open"
                onClick={() =>
                  attempt(
                    async () => setOpen(await loadSession(s.id)),
                    "Couldn't open that session. Please try again."
                  )
                }
              >
                <strong>{s.scenario}</strong>
                <span>
                  {s.dialect} {s.language}, {when(s.created_at)}
                </span>
                <span>
                  {s.clean_turns} of {s.user_turns} turns without a mistake
                </span>
              </button>
              {confirming === s.id ? (
                <span className="history-confirm">
                  <button
                    className="danger-button"
                    onClick={() =>
                      attempt(async () => {
                        await deleteSession(s.id);
                        await refresh();
                      }, "Couldn't delete that session. Please try again.")
                    }
                  >
                    Delete
                  </button>
                  <button className="button button-plain" onClick={() => setConfirming(null)}>
                    Keep
                  </button>
                </span>
              ) : (
                <button
                  className="history-delete"
                  aria-label={`Delete ${s.scenario}, ${when(s.created_at)}`}
                  onClick={() => setConfirming(s.id)}
                >
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <section className="recap-section history-account">
        <h2 className="recap-section-title">Delete account</h2>
        <p className="recap-section-lede">
          Permanently removes your account and every saved conversation. This can't be undone.
        </p>
        {confirming === "account" ? (
          <span className="history-confirm">
            <button
              className="danger-button"
              onClick={() =>
                attempt(deleteAccount, "Couldn't delete your account. Please try again.")
              }
            >
              Yes, delete everything
            </button>
            <button className="button button-plain" onClick={() => setConfirming(null)}>
              Cancel
            </button>
          </span>
        ) : (
          <button className="danger-button" onClick={() => setConfirming("account")}>
            Delete my account
          </button>
        )}
      </section>
    </div>
  );
}
