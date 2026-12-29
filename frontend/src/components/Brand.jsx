/** The wordmark. "Live" carries the same highlighter that marks slang in the app. */
export default function Brand({ onClick }) {
  const name = (
    <>
      Dialect<span className="highlight">Live</span>
    </>
  );
  return onClick ? (
    <button className="brand" onClick={onClick}>
      {name}
    </button>
  ) : (
    <span className="brand">{name}</span>
  );
}
