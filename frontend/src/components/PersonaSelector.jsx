/**
 * Step 01 — language + dialect picker.
 *
 * `languages` comes from GET /api/config via App.jsx; this component holds no
 * language data of its own, so adding a language is a backend-only change.
 */
export default function PersonaSelector({ languages, onSelect }) {
  return (
    <div className="panel">
      <h1>Who do you want to talk to?</h1>
      <p className="lede">
        Pick an accent. The AI keeps that voice, and its slang, for the whole conversation.
      </p>

      <div className="language-grid">
        {languages.map((lang) => (
          <div key={lang.id} className="language-card">
            <div className="language-card-header">
              <h2 className="language-name">{lang.name}</h2>
            </div>
            <div className="dialect-list">
              {lang.dialects.map((dialect) => (
                <button
                  key={dialect.id}
                  className="dialect-button"
                  onClick={() => onSelect({ language: lang.id, dialect: dialect.id })}
                  title={dialect.fullLabel}
                >
                  <span className="dialect-label">{dialect.label}</span>
                  <span className="dialect-sub">{dialect.sub}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
