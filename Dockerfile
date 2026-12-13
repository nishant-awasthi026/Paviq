# Paviq: the API, the studio, the landing page and the website widget, in one CPU-only image.
#
#   docker build -t paviq .
#   docker run -p 8000:8000 --env-file backend/.env -v paviq-data:/app/backend/data paviq
#
# Settings and secrets come from the environment at run time (never baked in): JWT_SECRET_KEY,
# MONGODB_URI, Qdrant_Cluster_Endpoint, Qdrant_API, GroqAPI, and the optional ones in .env.
# The volume keeps uploaded files, RAG settings and the downloaded embedding models across restarts.

# Stage 1: build the studio (React + Vite) from frontend/studio into frontend/public/studio
FROM node:24-slim AS studio
WORKDIR /src/frontend/studio
COPY frontend/studio/package.json frontend/studio/package-lock.json ./
RUN npm ci
COPY frontend/studio/ ./
RUN npm run build

# Stage 2: the server, with the static files and the studio build
FROM python:3.15-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HF_HOME=/app/backend/data/models \
    PORT=8000

WORKDIR /app

# CPU-only torch first: the default wheel pulls about 3 GB of CUDA libraries this server never uses
COPY requirements.txt .
RUN pip install --index-url https://download.pytorch.org/whl/cpu torch==2.15.0 \
 && pip install -r requirements.txt

COPY backend ./backend
COPY frontend/public ./frontend/public
COPY --from=studio /src/frontend/public/studio ./frontend/public/studio

RUN useradd --create-home --uid 10001 paviq \
 && mkdir -p /app/backend/data \
 && chown -R paviq /app/backend/data
USER paviq
WORKDIR /app/backend
VOLUME ["/app/backend/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s \
  CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ[\"PORT\"]}/health', timeout=4)"

# One worker: the embedding model, caches and rate limits live in the process.
# --proxy-headers so widget snippets get https:// links behind a load balancer.
CMD ["sh", "-c", "exec uvicorn main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
