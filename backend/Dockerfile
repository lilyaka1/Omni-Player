FROM golang:1.25-bookworm AS gofi-builder
ARG GOFI_VERSION=v2.3.5
RUN git clone --depth 1 --branch ${GOFI_VERSION} https://github.com/d-fi/GoFi.git /src/GoFi \
    && cd /src/GoFi \
    && mkdir -p /out \
    && go build -o /out/d-fi ./cmd/d-fi

FROM mirror.gcr.io/library/python:3.10-slim

WORKDIR /app
ENV DOWNLOADS_DIR=/app/downloads

# Install system dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    postgresql-client \
    ffmpeg \
    gcc \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Copy requirements and install Python dependencies
COPY requirements.txt ./
ENV PIP_DEFAULT_TIMEOUT=120
RUN pip install --no-cache-dir --retries 10 --default-timeout 120 -r requirements.txt
RUN pip install --no-cache-dir --retries 10 --default-timeout 120 --no-deps spotdl==4.5.2
COPY --from=gofi-builder /out/d-fi /usr/local/bin/d-fi

# Copy application
COPY . .

# Create non-root user
RUN useradd -m -u 1000 appuser && chown -R appuser:appuser /app
USER appuser

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD python -c "import requests; requests.get('http://localhost:8000/health')"

# Run application
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
