/**
 * The app's signature mark: the learner's words struck through, with the
 * natural version written above them in red pen. Pass `onClick` to make it a
 * button that opens the explanation.
 */
export default function Correction({ original, correction, onClick, expanded }) {
  const marks = (
    <>
      <ins className="correction-new">{correction}</ins>
      <s className="correction-old">{original}</s>
    </>
  );
  return onClick ? (
    <button
      type="button"
      className="correction correction-button"
      aria-expanded={expanded}
      onClick={onClick}
    >
      {marks}
    </button>
  ) : (
    <span className="correction">{marks}</span>
  );
}
