import { createRoot } from "react-dom/client"
import "./index.css"
import App from "./App"
import { startOptions } from "./route"
import { startTheme } from "./theme"

startTheme(startOptions.get("theme"))
createRoot(document.getElementById("root")!).render(<App />)
