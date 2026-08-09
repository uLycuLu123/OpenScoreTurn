import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { OpenScoreTurnPWA } from "../app/OpenScoreTurnPWA";
import "../app/globals.css";

const root = document.getElementById("root");

if (!root) throw new Error("OpenScoreTurn root element is missing.");

createRoot(root).render(
  <StrictMode>
    <OpenScoreTurnPWA />
  </StrictMode>,
);
