import logging
from pathlib import Path
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pymongo.errors import ConfigurationError, ConnectionFailure

from routes.auth import router as auth_router
from routes.kb import router as kb_router
from routes.public import router as public_router
from routes.rag import router as rag_router
from routes.widgets import router as widgets_router
from services.auth.db import ping_database
from services.auth.security import require_jwt_secret
from services.db_errors import OFFLINE, classify_db_error, describe_db_error

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
logger = logging.getLogger("uvicorn.error")

LOOPBACK = {"127.0.0.1", "::1", "localhost"}
LOCAL_DB_MESSAGES = {
    OFFLINE: "This computer seems to be offline, so Paviq can't reach its database. Check your internet connection.",
    "unreachable": "Paviq can't reach its database. Check your internet connection, then that MongoDB is running "
    "and allows this computer's IP address.",
}
REMOTE_DB_MESSAGE = "Paviq can't reach its database right now. Please try again in a few minutes."
PUBLIC_UNAVAILABLE_MESSAGE = "The assistant is temporarily unavailable. Please try again in a moment."


def _same_machine(request: Request) -> bool:
    """True when the browser runs on the server's own computer, as in local development."""
    client = request.client.host if request.client else ""
    return client in LOOPBACK and (request.url.hostname or "") in LOOPBACK


def database_unavailable(request: Request, exc: Exception) -> JSONResponse:
    """MongoDB can't be reached: answer 503 with a reason instead of a bare 500 and a traceback.

    Only a browser on the server's own computer learns why (its own internet is down, or the
    database isn't answering). Other users get a neutral message, and widget visitors on
    customers' websites get one that reveals nothing about the infrastructure.
    """
    reason = classify_db_error(exc)
    if reason is None:
        raise exc  # a wrong setting rather than the network: keep it a server error
    technical = describe_db_error(exc)
    logger.warning(
        "Database unreachable (%s) on %s %s: %s",
        "no internet connection" if reason == OFFLINE else "MongoDB isn't answering",
        request.method,
        request.url.path,
        technical,
    )
    if request.url.path.startswith("/api/public/"):
        detail = {"code": "temporarily_unavailable", "message": PUBLIC_UNAVAILABLE_MESSAGE}
    elif _same_machine(request):
        detail = {"code": "database_unreachable", "reason": reason, "message": LOCAL_DB_MESSAGES[reason], "technical": technical}
    else:
        detail = {"code": "database_unreachable", "reason": "unavailable", "message": REMOTE_DB_MESSAGE}
    return JSONResponse(status_code=503, content={"detail": detail}, headers={"Retry-After": "15"})


def create_app() -> FastAPI:
    require_jwt_secret()  # fail at startup rather than at the first sign-in

    app = FastAPI(
        title="PAVIQ SaaS Chatbot Backend",
        version="1.0.0",
        description="Knowledge Base management, configurable RAG pipeline, JWT auth, and system prompt engine.",
    )

    # Any origin may call the API: the studio sends a Bearer token (no cookies), and the
    # public widget routes check each request's Origin against the widget's allowed websites.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["Retry-After"],
    )

    app.add_exception_handler(ConnectionFailure, database_unavailable)
    app.add_exception_handler(ConfigurationError, database_unavailable)

    app.include_router(auth_router)
    app.include_router(kb_router)
    app.include_router(rag_router)
    app.include_router(widgets_router)
    app.include_router(public_router)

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

    @app.get("/health/db", tags=["Health"])
    def database_health() -> dict[str, str]:
        """Whether the server can reach MongoDB right now; the studio's "Try again" asks this."""
        ping_database()
        return {"status": "ok", "database": "reachable"}

    return app


app = create_app()
