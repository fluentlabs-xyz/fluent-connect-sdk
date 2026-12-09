import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fluent.xyz/connect/styles.css";
import App from "./App";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
