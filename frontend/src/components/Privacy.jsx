const contact = import.meta.env.VITE_CONTACT_EMAIL?.trim() || "dialectlive.app@gmail.com";

export default function Privacy({ onBack }) {
  return (
    <div className="panel privacy">
      <button className="back-link" onClick={onBack}>
        Back
      </button>
      <h1>Privacy</h1>

      <h2>What we save</h2>
      <p>
        Your email address, and for each conversation: the text of what was said, your
        corrections, the slang you heard, and the language, scenario and level you chose. Only
        your account can open them in the app.
      </p>

      <h2>What we don't save</h2>
      <p>
        We don't store recordings of your voice, and we don't show ads or sell your data. If you
        sign in with Google, we never see your Google password.
      </p>

      <h2>Who else handles your data</h2>
      <p>
        Your voice is sent live to Google's Gemini service, which produces the replies and
        corrections. Depending on the plan this app uses, Google may use that content to improve
        its products, so please don't share private information while practising. Supabase stores
        accounts and saved conversations. If something breaks, Sentry gets a report of the error,
        without your conversation, name or email. Our hosting providers process your IP address to deliver
        the app and prevent abuse.
      </p>

      <h2>Deleting your data</h2>
      <p>
        Open History to delete one conversation or your whole account. Copies in backups are
        removed when those backups expire.
        {contact ? ` Questions? Write to ${contact}.` : ""}
      </p>
    </div>
  );
}
