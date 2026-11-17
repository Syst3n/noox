FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY server.js deploy-guard.js overlay.js live-overlay.js ./
COPY public ./public
RUN mkdir /app/data && chown -R node:node /app
USER node
ENV NODE_ENV=production PORT=3000 NOOX_BIND=0.0.0.0
EXPOSE 3000
CMD ["node", "server.js"]

