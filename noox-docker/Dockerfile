FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.js deploy-guard.js ./
COPY public ./public
RUN mkdir /app/data && chown -R node:node /app
USER node
ENV NODE_ENV=production PORT=3000 NOOX_BIND=0.0.0.0
EXPOSE 3000
CMD ["node", "server.js"]

