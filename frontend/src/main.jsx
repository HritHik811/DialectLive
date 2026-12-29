import ReactDOM from "react-dom/client";
import App from "./App.jsx";
import { initMonitoring } from "./lib/monitoring.js";
import "@fontsource-variable/atkinson-hyperlegible-next/index.css";
import "@fontsource/shantell-sans/500.css";
import "./styles.css";

// Note: intentionally NOT wrapped in <React.StrictMode>. Strict Mode's dev-only
// double-invoke of effects (mount -> cleanup -> mount) tears down the
// WebSocket/mic session opened in LiveSession's effect before it finishes
// connecting, which surfaces as "WebSocket is closed before the connection
// is established." LiveSession's start()/stop() already do real resource
// setup/teardown (a WebSocket, a mic stream, two AudioContexts), so it isn't
// idempotent the way Strict Mode expects — hence opting out here rather than
// working around it with extra guards.
initMonitoring();

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
