import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { queryClient } from "./queries.ts";
import { startTheme } from "./theme.ts";
import "./styles.css";

startTheme();

// This UI is only ever served to the signed-in owner. Share pages look for the mark to offer the
// owner a way back here. See site.js in the content Worker.
try {
  localStorage.setItem("keepstuff-owner", "1");
} catch {
  // Storage is blocked. Share pages then look the way readers see them.
}

const root = document.getElementById("root");
if (!root) throw new Error("The page has no root element");
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
