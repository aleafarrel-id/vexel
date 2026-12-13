import "./styles/globals.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installVisualViewportKeyboardSync } from "./lib/visual-viewport";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root DOM container #root was not found.");
}

installVisualViewportKeyboardSync();

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
