import { useState } from "react";
import { diffWords } from "diff";
import Correction from "./Correction.jsx";
import { categoryLabel } from "../lib/recap.js";

export default function TranscriptFeed({ transcript }) {
  return (
    <div className="transcript-feed">
      {transcript.length === 0 && (
        <div className="transcript-empty">Say hello to start. Your words and corrections appear here.</div>
      )}

      {transcript.map((turn) =>
        turn.role === "user" ? (
          <div key={turn.id} className="chat-row chat-row-user">
            <span className="speaker">You</span>
            <div className="turn turn-user">
              <UserTurnText text={turn.text} feedback={turn.feedback} />
            </div>
          </div>
        ) : (
          <div key={turn.id} className="chat-row chat-row-ai">
            <span className="speaker">Local</span>
            <div className="turn turn-ai">
              <AiTurnText text={turn.text} slangUsed={turn.slangUsed} />
            </div>
          </div>
        )
      )}
    </div>
  );
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Split `text` into segments, flagging the ones that match any of `phrases`.
 * Longest phrases first so overlapping matches resolve to the fuller phrase.
 */
function splitOnPhrases(text, phrases) {
  const usable = phrases.filter((phrase) => phrase && phrase.trim());
  if (usable.length === 0) return [{ value: text, hit: false }];

  const pattern = new RegExp(
    `(${usable
      .map(escapeRegExp)
      .sort((a, b) => b.length - a.length)
      .join("|")})`,
    "gi"
  );
  const lookup = new Set(usable.map((phrase) => phrase.toLowerCase()));

  return text
    .split(pattern)
    .filter((piece) => piece !== "" && piece !== undefined)
    .map((piece) => ({ value: piece, hit: lookup.has(piece.toLowerCase()) }));
}

/**
 * The user's turn. When the model returned structured `corrections`, each
 * mistake is struck through with the natural version written above it, and
 * opens to a one-line explanation. Older
 * or looser model output (only `corrected_text`) falls back to a word diff.
 */
function UserTurnText({ text, feedback }) {
  if (!feedback || !feedback.hadErrors) {
    return <span className="turn-text">{text}</span>;
  }

  const corrections = feedback.corrections ?? [];
  if (corrections.length > 0) {
    return <CorrectionList text={text} corrections={corrections} note={feedback.errorNotes} />;
  }
  return (
    <DiffFallback text={text} correctedText={feedback.correctedText} note={feedback.errorNotes} />
  );
}

function CorrectionList({ text, corrections, note }) {
  const [openIndex, setOpenIndex] = useState(null);
  const segments = splitOnPhrases(
    text,
    corrections.map((correction) => correction.original)
  );
  const indexOf = (phrase) =>
    corrections.findIndex((c) => c.original?.toLowerCase() === phrase.toLowerCase());
  const toggle = (i) => setOpenIndex(openIndex === i ? null : i);

  // The model sometimes quotes a phrase the transcript spells differently.
  // Those can't be written above the words, so they're listed underneath.
  const placed = new Set(segments.filter((s) => s.hit).map((s) => indexOf(s.value)));

  return (
    <>
      <span className="turn-text">
        {segments.map((segment, i) => {
          if (!segment.hit) return <span key={i}>{segment.value}</span>;
          const index = indexOf(segment.value);
          return (
            <Correction
              key={i}
              original={segment.value}
              correction={corrections[index].correction}
              expanded={openIndex === index}
              onClick={() => toggle(index)}
            />
          );
        })}
      </span>

      {placed.size < corrections.length && (
        <div className="correction-chips">
          {corrections.map((correction, i) =>
            placed.has(i) ? null : (
              <button
                key={i}
                type="button"
                className="correction-chip"
                aria-expanded={openIndex === i}
                onClick={() => toggle(i)}
              >
                {correction.correction}
                <ChevronIcon open={openIndex === i} />
              </button>
            )
          )}
        </div>
      )}

      {openIndex !== null && corrections[openIndex] && (
        <CorrectionDetail correction={corrections[openIndex]} />
      )}

      {note && <div className="feedback-note">{note}</div>}
    </>
  );
}

function CorrectionDetail({ correction }) {
  return (
    <div className="correction-detail">
      <div className="correction-detail-row">
        <span className="correction-detail-key">You said</span>
        <span className="correction-detail-original">{correction.original}</span>
      </div>
      <div className="correction-detail-row">
        <span className="correction-detail-key">Natural</span>
        <span className="correction-detail-fixed">{correction.correction}</span>
      </div>
      {correction.explanation && (
        <p className="correction-detail-why">{correction.explanation}</p>
      )}
      {correction.category && (
        <span className="category-badge">{categoryLabel(correction.category)}</span>
      )}
    </div>
  );
}

/**
 * Pre-`corrections` behaviour: strike the removed words inline and show the
 * added words as chips, rather than repeating the whole rewritten sentence.
 */
function DiffFallback({ text, correctedText, note }) {
  if (!correctedText) return <span className="turn-text">{text}</span>;

  const parts = diffWords(text, correctedText);
  const segments = [];
  const additions = [];

  parts.forEach((part, i) => {
    if (part.removed) {
      segments.push({ key: i, value: part.value, removed: true });
    } else if (part.added) {
      const trimmed = part.value.trim();
      if (trimmed) additions.push(trimmed);
    } else {
      segments.push({ key: i, value: part.value, removed: false });
    }
  });

  return (
    <>
      <span className="turn-text">
        {segments.map((seg) =>
          seg.removed ? (
            <s key={seg.key} className="strike">
              {seg.value}
            </s>
          ) : (
            <span key={seg.key}>{seg.value}</span>
          )
        )}
      </span>
      {additions.length > 0 && (
        <div className="correction-chips">
          {additions.map((addition, i) => (
            <span key={i} className="correction-chip">
              {addition}
            </span>
          ))}
        </div>
      )}
      {note && <div className="feedback-note">{note}</div>}
    </>
  );
}

/**
 * The AI's reply, with any regional slang it used rendered as a chip. Clicking
 * a chip opens a card with the idiomatic meaning, the literal sense, and a note
 * on when a learner should use it — click rather than hover, so it works on
 * touch and with a keyboard.
 */
function AiTurnText({ text, slangUsed }) {
  const [openTerm, setOpenTerm] = useState(null);

  if (!slangUsed || slangUsed.length === 0) {
    return <span className="turn-text">{text}</span>;
  }

  const terms = slangUsed.map((entry) => entry.term).filter(Boolean);
  if (terms.length === 0) {
    return <span className="turn-text">{text}</span>;
  }

  const segments = splitOnPhrases(text, terms);
  const active = slangUsed.find(
    (entry) => entry.term && entry.term.toLowerCase() === openTerm
  );

  return (
    <>
      <span className="turn-text">
        {segments.map((segment, i) => {
          if (!segment.hit) return <span key={i}>{segment.value}</span>;
          const key = segment.value.toLowerCase();
          return (
            <button
              key={i}
              type="button"
              className={`slang-term highlight${openTerm === key ? " slang-term-open" : ""}`}
              aria-expanded={openTerm === key}
              onClick={() => setOpenTerm(openTerm === key ? null : key)}
            >
              {segment.value}
            </button>
          );
        })}
      </span>

      {active && (
        <div className="slang-card">
          <div className="slang-card-head">
            <span className="slang-card-term">{active.term}</span>
            <span className="category-badge">Slang</span>
          </div>
          {active.meaning && (
            <div className="slang-card-row">
              <span className="slang-card-key">Means here</span>
              <span>{active.meaning}</span>
            </div>
          )}
          {active.literal && (
            <div className="slang-card-row">
              <span className="slang-card-key">Literally</span>
              <span className="slang-card-literal">{active.literal}</span>
            </div>
          )}
          {active.usage_note && <p className="slang-card-note">{active.usage_note}</p>}
        </div>
      )}
    </>
  );
}

function ChevronIcon({ open }) {
  return (
    <svg
      className={`chip-chevron${open ? " chip-chevron-open" : ""}`}
      viewBox="0 0 24 24"
      width="11"
      height="11"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
    >
      <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

