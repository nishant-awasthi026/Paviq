from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from routes.auth import router as auth_router
from routes.kb import router as kb_router
from routes.rag import router as rag_router

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"


def create_app() -> FastAPI:
    app = FastAPI(
        title="PAVIQ SaaS Chatbot Backend",
        version="1.0.0",
        description="Knowledge Base management, configurable RAG pipeline, JWT auth, and system prompt engine.",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(auth_router)
    app.include_router(kb_router)
    app.include_router(rag_router)

    if FRONTEND_DIR.exists():
        app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")

        @app.get("/", include_in_schema=False)
        def serve_landing() -> FileResponse:
            landing = FRONTEND_DIR / "landing.html"
            if landing.exists():
                return FileResponse(landing)
            return FileResponse(FRONTEND_DIR / "index.html")

        @app.get("/app", include_in_schema=False)
        def serve_ui() -> FileResponse:
            return FileResponse(FRONTEND_DIR / "index.html")

    @app.get("/health", tags=["Health"])
    def health_check() -> dict[str, str]:
        return {"status": "ok"}

    return app


app = create_app()
