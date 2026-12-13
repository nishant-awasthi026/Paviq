import logging
from pathlib import Path

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.types import Scope
from pymongo.errors import ConfigurationError, ConnectionFailure
from qdrant_client.http.exceptions import ResponseHandlingException, UnexpectedResponse

from routes import get_kb_manager
from routes.auth import router as auth_router
from routes.kb import router as kb_router
from routes.metrics import router as metrics_router
from routes.public import router as public_router
from routes.rag import router as rag_router
from routes.widgets import router as widgets_router
from services.auth.db import ping_database
from services.auth.security import require_jwt_secret
from services.db_errors import MONGODB, OFFLINE, QDRANT, UNREACHABLE, classify_outage, describe_db_error
from services.knowledge_base.manager import KnowledgeBaseManager

# What the browser loads: the landing page, the chat widget and, once built, the studio
PUBLIC_DIR = Path(__file__).resolve().parent.parent / "frontend" / "public"
STUDIO_BUILD = PUBLIC_DIR / "studio"  # written by `npm run build` in frontend/studio
logger = logging.getLogger("uvicorn.error")

LOOPBACK = {"127.0.0.1", "::1", "localhost"}
LOCAL_DB_MESSAGES = {
    (MONGODB, OFFLINE): "This computer seems to be offline, so Paviq can't reach its database. "
    "Check your internet connection.",
    (MONGODB, UNREACHABLE): "Paviq can't reach its database. Check your internet connection, then that MongoDB "
    "is running and allows this computer's IP address.",
    (QDRANT, OFFLINE): "This computer seems to be offline, so Paviq can't reach Qdrant, where your documents "
    "are stored. Check your internet connection.",
    (QDRANT, UNREACHABLE): "Paviq can't reach Qdrant, where your documents are stored. Check your internet "
    "connection, then that your Qdrant cluster is running and Qdrant_Cluster_Endpoint in .env is right.",
}
SERVICE_NAMES = {MONGODB: "MongoDB", QDRANT: "Qdrant"}
REMOTE_DB_MESSAGE = "Paviq can't reach its database right now. Please try again in a few minutes."
PUBLIC_UNAVAILABLE_MESSAGE = "The assistant is temporarily unavailable. Please try again in a moment."


class CachedStaticFiles(StaticFiles):
    """Static files with a Cache-Control header.

    Fonts, images and the vendored libraries rarely change: browsers keep them for a week.
    The studio's built files carry a hash of their contents in their names, so they are kept
    for a year; the page that names them (served at /app) is checked on every load. The
    widget script runs on customers' websites, so it is reused for five minutes. Other
    scripts and styles are checked on every load (a cheap 304 when unchanged), so a deploy
    reaches everyone at once.
    """

    LONG = "public, max-age=604800"
    HASHED = "public, max-age=31536000, immutable"
    WIDGET = "public, max-age=300"
    LONG_SUFFIXES = (".woff2", ".png", ".jpg", ".webp", ".svg")

    def file_response(self, full_path, stat_result, scope: Scope, status_code: int = 200):
        response = super().file_response(full_path, stat_result, scope, status_code)
        path = scope["path"]
        if "/studio/assets/" in path:
            response.headers["Cache-Control"] = self.HASHED
        elif path.endswith("/widget.js"):
            response.headers["Cache-Control"] = self.WIDGET
        elif "/vendor/" in path or path.endswith(self.LONG_SUFFIXES):
            response.headers["Cache-Control"] = self.LONG
        else:
            response.headers["Cache-Control"] = "no-cache"
        return response


def _same_machine(request: Request) -> bool:
    """True when the browser runs on the server's own computer, as in local development."""
    client = request.client.host if request.client else ""
    return client in LOOPBACK and (request.url.hostname or "") in LOOPBACK


def database_unavailable(request: Request, exc: Exception) -> JSONResponse:
    """MongoDB or Qdrant can't be reached: answer 503 with a reason instead of a 500 and a traceback.

    Only a browser on the server's own computer learns why (its own internet is down, or which
    database isn't answering). Other users get a neutral message, and widget visitors on
    customers' websites get one that reveals nothing about the infrastructure.
    """
    outage = classify_outage(exc)
    if outage is None:
        raise exc  # a wrong setting or a bug rather than the network: keep it a server error
    service, reason = outage
    technical = describe_db_error(exc)
    logger.warning(
        "%s unreachable (%s) on %s %s: %s",
        SERVICE_NAMES[service],
        "no internet connection" if reason == OFFLINE else "not answering",
        request.method,
        request.url.path,
        technical,
    )
    if request.url.path.startswith("/api/public/"):
        detail = {"code": "temporarily_unavailable", "message": PUBLIC_UNAVAILABLE_MESSAGE}
    elif _same_machine(request):
        detail = {
            "code": "database_unreachable",
            "service": service,
            "reason": reason,
            "message": LOCAL_DB_MESSAGES[(service, reason)],
            "technical": technical,
        }
    else:
        detail = {"code": "database_unreachable", "reason": "unavailable", "message": REMOTE_DB_MESSAGE}
    return JSONResponse(status_code=503, content={"detail": detail}, headers={"Retry-After": "15"})


def create_app() -> FastAPI:
    require_jwt_secret()  # fail at startup rather than at the first sign-in

    app = FastAPI(
        title="Paviq API",
        version="1.0.0",
        description="Knowledge base, RAG settings, the studio Playground, the website widget and its metrics.",
        # No Swagger UI, ReDoc or OpenAPI schema on the public server: /docs is the written
        # documentation (the studio build's docs.html), which covers the REST API too.
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    # Pages, scripts and JSON shrink by about 70% on the wire. Server-Sent Events are left
    # alone (Starlette never compresses text/event-stream), so answers still stream.
    app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=6)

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
    app.add_exception_handler(ResponseHandlingException, database_unavailable)
    app.add_exception_handler(UnexpectedResponse, database_unavailable)

    app.include_router(auth_router)
    app.include_router(kb_router)
    app.include_router(rag_router)
    app.include_router(widgets_router)
    app.include_router(metrics_router)
    app.include_router(public_router)

    if PUBLIC_DIR.exists():
        app.mount("/static", CachedStaticFiles(directory=str(PUBLIC_DIR)), name="static")

        def studio_page(name: str) -> Response:
            # The studio's pages come from its build; a fresh clone has none until it is built
            page = STUDIO_BUILD / name
            if not page.exists():
                return PlainTextResponse(
                    "The studio isn't built yet. Run `npm install` and `npm run build` in frontend/studio.",
                    status_code=503,
                )
            return FileResponse(page, headers={"Cache-Control": "no-cache"})

        @app.get("/", include_in_schema=False)
        def serve_landing() -> FileResponse:
            return FileResponse(PUBLIC_DIR / "landing.html", headers={"Cache-Control": "no-cache"})

        @app.get("/app", include_in_schema=False)
        def serve_ui() -> Response:
            return studio_page("index.html")  # the studio (React)

        @app.get("/docs", include_in_schema=False)
        def serve_docs() -> Response:
            return studio_page("docs.html")  # the documentation, built alongside the studio

    @app.get("/health", tags=["Health"])
    def health_check() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/health/db", tags=["Health"])
    def database_health(manager: KnowledgeBaseManager = Depends(get_kb_manager)) -> dict[str, str]:
        """Whether the server can reach MongoDB and Qdrant right now; the studio's "Try again" asks this."""
        ping_database()
        manager.ping_vector_store()
        return {"status": "ok", "database": "reachable", "vector_store": "reachable"}

    return app


app = create_app()
