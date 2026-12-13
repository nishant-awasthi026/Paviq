import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "@/index.css"
import DocsApp from "@/docs/docs-app"

// Native jumps to #anchors (and find-in-page) stop below the sticky header
document.documentElement.style.scrollPaddingTop = "72px"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DocsApp />
  </StrictMode>
)
