# Container image for the DialectLive backend.
#
# Not needed for the Render deployment in DEPLOY.md (that uses Render's native
# Python runtime, which skips Docker build minutes entirely). This exists for
# the always-on self-hosted path - an Oracle Cloud Always Free VM, or any
# Docker host - via deploy/docker-compose.yml.
#
# Multi-arch base, so this builds unchanged on arm64 (Oracle Ampere) and amd64.

FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Dependencies first, so edits to application code don't re-resolve pip.
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY . ./

# Drop privileges. The app writes nothing to disk, so it needs no write access
# anywhere in the image.
RUN useradd --create-home --uid 10001 app && chown -R app:app /app
USER app

ENV PORT=8000
EXPOSE 8000

# sh -c so ${PORT} expands: platforms that inject a port (Render, Cloud Run)
# set it at runtime, not build time.
# --workers 1 is load-bearing: rate_limit.py counts in process.
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000} --workers 1 --ws-max-size 65536"]
