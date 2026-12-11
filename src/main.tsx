import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import Mini from "./Mini";
import "./styles.css";

import { getCurrentWindow } from "@tauri-apps/api/window";

// The mini window loads the same index.html (see open_mini in src-tauri/src/main.rs);
// its window label says which view to show. A "#mini" in the URL was encoded as
// %23 by the asset server, so the mini page never loaded and stayed blank.
const isMini = (() => { try { return getCurrentWindow().label === "mini"; } catch { return false; } })();
ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode>{isMini ? <Mini /> : <App />}</React.StrictMode>);
