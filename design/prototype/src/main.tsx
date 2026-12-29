import { createRoot } from "react-dom/client"
import "./index.css"
import App, { applyTheme, startTheme } from "./App"

applyTheme(startTheme)
createRoot(document.getElementById("root")!).render(<App />)
