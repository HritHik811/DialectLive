import { useState } from "react";
import Brand from "./Brand.jsx";
import Correction from "./Correction.jsx";

// Written examples of what a conversation looks like, one per place. They only
// illustrate the marks; real languages and scenes come from the server config.
const EXAMPLES = [
  {
    city: "Vienna",
    lang: "de",
    before: "Ich möchte ",
    original: "ein Käsekrainer",
    correction: "eine Käsekrainer",
    after: ", bitte.",
    why: "Käsekrainer is feminine, so it takes eine.",
    reply: ["", "Passt!", " Süßer Senf oder scharfer?"],
    english: "Sweet mustard or hot?",
    slang: "Passt",
    meaning: "“Fine, that works.” You'll hear it all day in Vienna.",
  },
  {
    city: "Mexico City",
    lang: "es",
    before: "Dos tacos, por favor. ¿Cuánto ",
    original: "cuesta",
    correction: "cuestan",
    after: "?",
    why: "Two tacos are plural, so the verb is too.",
    reply: ["", "Ahorita", " se los preparo. ¿Con todo?"],
    english: "I'll make them for you. With everything?",
    slang: "Ahorita",
    meaning: "“In a bit.” It could mean one minute or twenty.",
  },
  {
    city: "Montreal",
    lang: "fr",
    before: "Je veux aller ",
    original: "à le",
    correction: "au",
    after: " marché.",
    why: "À and le always join up into au.",
    reply: ["Parfait, embarque dans le ", "char", "."],
    english: "Great, hop in the car.",
    slang: "Char",
    meaning: "“Car” in Québec. In Paris it's une voiture.",
  },
  {
    city: "London",
    lang: "en",
    before: "I ",
    original: "am here since",
    correction: "have been here for",
    after: " two days.",
    why: "Something still going on takes have been, and a length of time takes for.",
    reply: ["Brilliant. First time in London, ", "mate", "?"],
    english: null,
    slang: "Mate",
    meaning: "A friendly word for anyone, strangers included.",
  },
];

const REVIEW = [
  {
    before: "…weil ich ",
    original: "habe keine Zeit",
    correction: "keine Zeit habe",
    after: ".",
    why: "After weil, the verb goes to the end.",
  },
  {
    before: "Ich fahre mit ",
    original: "der",
    correction: "dem",
    after: " Bus.",
    why: "Mit always takes the dative.",
  },
  {
    before: "Ich ",
    original: "bin",
    correction: "habe",
    after: " zehn Minuten gewartet.",
    why: "Warten forms its past with haben.",
  },
];

const WORDS = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");
const inWords = (n) => WORDS[n] ?? String(n);
const capitalise = (text) => text[0].toUpperCase() + text.slice(1);

export default function LandingPage({ config, signedIn, onStart, onPrivacy }) {
  // The offline stub lists one language, which would misdescribe the app.
  const live = config && !config.isFallback;
  const accents = live ? config.languages.reduce((n, l) => n + l.dialects.length, 0) : 0;

  return (
    <div className="landing">
      <nav className="landing-nav">
        <Brand />
        <button className="button button-quiet" onClick={onStart}>
          {signedIn ? "Continue" : "Sign in"}
        </button>
      </nav>

      <header className="hero">
        <div className="hero-text">
          <h1>Talk to a local before you travel</h1>
          <p>
            Speak out loud with an AI that plays a local, and see your mistakes marked as you go.
          </p>
          <button className="button button-primary button-large landing-start-button" onClick={onStart}>
            Start talking
          </button>
        </div>
        <ExampleSheet />
      </header>

      {live && (
        <section className="landing-section">
          <h2>
            {capitalise(inWords(accents))} accents in {inWords(config.languages.length)} languages
          </h2>
          <dl className="accent-table">
            {config.languages.map((language) => (
              <div key={language.id} className="accent-row">
                <dt>{language.name}</dt>
                <dd>
                  {language.dialects.map((dialect) => (
                    <span key={dialect.id} className="accent">
                      {dialect.label}
                      <small>{dialect.sub}</small>
                    </span>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      <section className="landing-section landing-split">
        <div>
          <h2>Start in the middle of something</h2>
          <p>
            You choose the scene and your level. The other person already has a reason to talk to
            you.
          </p>
        </div>
        <ul className="scene-list">
          {live &&
            config.scenarios.map((scenario) => (
              <li key={scenario.id}>
                <strong>{scenario.label}</strong>
                <span>{scenario.description}</span>
              </li>
            ))}
          <li>
            <strong>Or write your own</strong>
            <span>A flat viewing, a job interview, returning a faulty phone.</span>
          </li>
        </ul>
      </section>

      <section className="landing-section landing-split landing-split-flipped">
        <div>
          <h2>Leave with a page of corrections</h2>
          <p>
            Each review lists what you got wrong, why, and what you keep getting wrong. It stays in
            your history, and you can export it to your notes.
          </p>
        </div>
        <figure className="sheet">
          <figcaption className="sheet-caption">Example review, German</figcaption>
          <ol className="review-lines">
            {REVIEW.map((line) => (
              <li key={line.correction}>
                <p lang="de" className="marked-line">
                  {line.before}
                  <Correction original={line.original} correction={line.correction} />
                  {line.after}
                </p>
                <p className="why">{line.why}</p>
              </li>
            ))}
          </ol>
        </figure>
      </section>

      <section className="closing">
        <div>
          <h2>Make your mistakes here first</h2>
          <p>We don't save recordings of your voice, and you can delete your history anytime.</p>
        </div>
        <button className="button button-on-ink button-large" onClick={onStart}>
          Start talking
        </button>
      </section>

      <footer className="landing-footer">
        <Brand />
        <button className="link" onClick={onPrivacy}>
          Privacy
        </button>
      </footer>
    </div>
  );
}

/** One short exchange, marked the way the app marks it, in the place you pick. */
function ExampleSheet() {
  const [index, setIndex] = useState(0);
  const example = EXAMPLES[index];
  const [start, term, end] = example.reply;

  return (
    <figure className="sheet hero-sheet">
      <figcaption className="sheet-caption">Example conversation</figcaption>
      <div className="city-switch" role="group" aria-label="Example place">
        {EXAMPLES.map((option, i) => (
          <button key={option.city} aria-pressed={i === index} onClick={() => setIndex(i)}>
            {option.city}
          </button>
        ))}
      </div>

      {/* A new key replays the pen stroke when the place changes. */}
      <div className="example" key={example.city} aria-live="polite">
        <div className="example-turn">
          <span className="speaker">You</span>
          <p lang={example.lang} className="marked-line">
            {example.before}
            <Correction original={example.original} correction={example.correction} />
            {example.after}
          </p>
          <p className="why">{example.why}</p>
        </div>
        <div className="example-turn">
          <span className="speaker">Local</span>
          <p lang={example.lang} className="marked-line">
            {start}
            <span className="highlight">{term}</span>
            {end}
          </p>
          {example.english && <p className="translation">{example.english}</p>}
          <p className="why">
            <strong>{example.slang}</strong> {example.meaning}
          </p>
        </div>
      </div>
    </figure>
  );
}
