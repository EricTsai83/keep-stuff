import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApiError } from "./api.ts";
import { App } from "./app.tsx";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Only an outage is worth another try. Every other answer would be the same.
      retry: (failures, error) =>
        failures < 2 && !(error instanceof ApiError && error.code !== "UNAVAILABLE"),
    },
  },
});

// This UI is only ever served to the signed-in owner. Share pages look for the mark to offer the
// owner a way back here. See share.js in the content Worker.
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
