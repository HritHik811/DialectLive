import { useMemo } from "react";
import Correction from "./Correction.jsx";
import {
  buildRecap,
  categoryLabel,
  downloadText,
  recapFilename,
  recapToJson,
  recapToMarkdown,
} from "../lib/recap.js";

/**
 * Post-session study recap: what you got wrong, what you kept getting wrong,
 * and the slang you heard — with Markdown/JSON export so it can go into
 * whatever notes or flashcard app the learner already uses.
 */
const SAVE_TEXT = {
  saving: "Saving to your history…",
  saved: "Saved to your history",
  failed: "This session couldn't be saved to your history.",
};

export default function SessionRecap({
  transcript,
  meta,
  onBack,
  onRestart,
  saver = null,
  backLabel = "Choose another scene",
}) {
  const recap = useMemo(() => buildRecap(transcript), [transcript]);

  const exportMarkdown = () =>
    downloadText(recapFilename(meta, "md"), recapToMarkdown(recap, meta), "text/markdown");
  const exportJson = () =>
    downloadText(recapFilename(meta, "json"), recapToJson(recap, meta), "application/json");

  const subtitle = [meta.dialectLabel, meta.languageName].filter(Boolean).join(" ");

  return (
    <div className="recap-shell">
      <div className="recap-header">
        <div>
          <h1>What to work on</h1>
          <p className="lede recap-lede">
            {meta.scenarioLabel}, in {subtitle}
            {meta.proficiencyLabel ? ` at level ${meta.proficiencyLabel}` : ""}
          </p>
          {saver && SAVE_TEXT[saver.state] && (
            <p className={`save-state save-state-${saver.state}`} role="status">
              {SAVE_TEXT[saver.state]}{" "}
              {saver.state === "failed" && (
                <button className="config-banner-retry" onClick={saver.retry}>
                  Try again
                </button>
              )}
            </p>
          )}
        </div>
        <div className="recap-actions">
          <button className="button button-plain" onClick={exportMarkdown}>
            Export Markdown
          </button>
          <button className="button button-plain" onClick={exportJson}>
            Export JSON
          </button>
        </div>
      </div>

      <div className="recap-stats">
        <Stat label="Your turns" value={recap.userTurns} />
        <Stat
          label="Clean turns"
          value={recap.accuracy === null ? "—" : `${recap.cleanTurns} (${recap.accuracy}%)`}
        />
        <Stat label="Corrections" value={recap.corrections.length} />
        <Stat label="Slang heard" value={recap.slang.length} />
      </div>

      {recap.userTurns === 0 && (
        <p className="recap-empty">
          No speaking turns were captured, so there's nothing to review yet.
        </p>
      )}

      {recap.recurring.length > 0 && (
        <section className="recap-section">
          <h2 className="recap-section-title">Worth drilling</h2>
          <p className="recap-section-lede">
            These came up more than once, so fix them first.
          </p>
          <div className="pattern-list">
            {recap.recurring.map((pattern) => (
              <div key={pattern.category} className="pattern-card">
                <div className="pattern-card-head">
                  <span className="pattern-card-label">{pattern.label}</span>
                  <span className="pattern-card-count">{pattern.count}×</span>
                </div>
                <ul className="pattern-examples">
                  {pattern.examples.map((example, i) => (
                    <li key={i}>
                      <Correction original={example.original} correction={example.correction} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}

      {recap.corrections.length > 0 ? (
        <section className="recap-section">
          <h2 className="recap-section-title">Every correction</h2>
          <div className="recap-correction-list">
            {recap.corrections.map((correction, i) => (
              <div key={i} className="recap-correction">
                <div className="recap-correction-main">
                  <Correction original={correction.original} correction={correction.correction} />
                </div>
                <div className="recap-correction-meta">
                  <span className="category-badge">{categoryLabel(correction.category)}</span>
                  {correction.explanation && (
                    <span className="recap-correction-why">{correction.explanation}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : (
        recap.userTurns > 0 && (
          <section className="recap-section">
            <h2 className="recap-section-title">Every correction</h2>
            <p className="recap-section-lede">
              Nothing to correct in this conversation.
            </p>
          </section>
        )
      )}

      {recap.slang.length > 0 && (
        <section className="recap-section">
          <h2 className="recap-section-title">Slang you heard</h2>
          <div className="recap-slang-list">
            {recap.slang.map((entry) => (
              <div key={entry.term} className="recap-slang">
                <div className="recap-slang-head">
                  <span className="recap-slang-term highlight">{entry.term}</span>
                  {entry.count > 1 && (
                    <span className="recap-slang-count">{entry.count}×</span>
                  )}
                </div>
                {entry.meaning && <div className="recap-slang-meaning">{entry.meaning}</div>}
                {entry.literal && (
                  <div className="recap-slang-literal">Literally “{entry.literal}”</div>
                )}
                {entry.usageNote && (
                  <div className="recap-slang-note">{entry.usageNote}</div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="recap-footer">
        <button className="button button-primary" onClick={onRestart}>
          Practise again
        </button>
        <button className="back-link recap-back" onClick={onBack}>
          {backLabel}
        </button>
      </div>
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div className="recap-stat">
      <span className="recap-stat-value">{value}</span>
      <span className="recap-stat-label">{label}</span>
    </div>
  );
}
