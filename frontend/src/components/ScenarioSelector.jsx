import { useState } from "react";

/**
 * Step 02 — scenario picker, learner level, and the custom-scenario form.
 *
 * `scenarios`, `proficiencyLevels` and `customScenario.maxChars` all come from
 * GET /api/config via App.jsx, so the server stays the source of truth
 * (including the length cap, which it enforces on arrival).
 */
export default function ScenarioSelector({
  persona,
  scenarios,
  proficiencyLevels,
  proficiency,
  onProficiencyChange,
  customScenario,
  onSelect,
  onBack,
}) {
  const [customText, setCustomText] = useState("");
  const maxChars = customScenario?.maxChars ?? 160;
  const trimmedCustom = customText.trim();

  function submitCustom(event) {
    event.preventDefault();
    if (!trimmedCustom) return;
    onSelect(customScenario.id, { customScenario: trimmedCustom });
  }

  return (
    <div className="panel">
      <button className="back-link" onClick={onBack}>
        Change language
      </button>
      <h1>Choose a scene</h1>
      <p className="lede">
        You'll be talking to a local in {persona.dialectLabel} {persona.languageName}.
      </p>

      <fieldset className="level-picker">
        <legend className="level-picker-legend">Your level</legend>
        <div className="level-options">
          {proficiencyLevels.map((level) => (
            <button
              key={level.id}
              type="button"
              className={`level-option${level.id === proficiency ? " level-option-active" : ""}`}
              aria-pressed={level.id === proficiency}
              onClick={() => onProficiencyChange(level.id)}
            >
              <span className="level-option-label">{level.label}</span>
              <span className="level-option-desc">{level.description}</span>
            </button>
          ))}
        </div>
        <p className="level-picker-hint">
          Sets how fast the AI speaks and how much slang it uses. You can change it
          mid-conversation.
        </p>
      </fieldset>

      <div className="scenario-grid">
        {scenarios.map((s) => (
          <button key={s.id} className="scenario-card" onClick={() => onSelect(s.id)}>
            <span className="scenario-label">{s.label}</span>
            <span className="scenario-desc">{s.description}</span>
          </button>
        ))}
      </div>

      <form className="custom-scenario" onSubmit={submitCustom}>
        <label className="custom-scenario-label" htmlFor="custom-scenario-input">
          Or describe your own
        </label>
        <div className="custom-scenario-row">
          <input
            id="custom-scenario-input"
            className="custom-scenario-input"
            type="text"
            value={customText}
            maxLength={maxChars}
            placeholder="A flat viewing, a job interview, returning a faulty phone"
            onChange={(event) => setCustomText(event.target.value)}
          />
          <button
            className="button button-primary"
            type="submit"
            disabled={!trimmedCustom}
          >
            Start
          </button>
        </div>
        <div className="custom-scenario-meta">
          <span>The AI plays whoever you'd really be talking to.</span>
          <span className="custom-scenario-count">
            {customText.length}/{maxChars}
          </span>
        </div>
      </form>
    </div>
  );
}
