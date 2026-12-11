import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import Mini from "./Mini";
import "./styles.css";

// The mini window loads index.html#mini (see open_mini in src-tauri/src/main.rs).
const isMini = window.location.hash === "#mini";
ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode>{isMini ? <Mini /> : <App />}</React.StrictMode>);
