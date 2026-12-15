FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ffmpeg ca-certificates \
    && python3 -m venv /opt/extractor \
    && /opt/extractor/bin/pip install --no-cache-dir --upgrade yt-dlp \
    && rm -rf /var/lib/apt/lists/*
ENV PATH="/opt/extractor/bin:$PATH" NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev --no-audit --no-fund; else npm install --omit=dev --no-audit --no-fund; fi
COPY --chown=node:node . .
USER node
EXPOSE 10000
CMD ["npm","start"]
