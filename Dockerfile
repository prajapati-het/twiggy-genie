FROM node:20-bookworm-slim

ENV NODE_ENV=production \
    PORT=8080 \
    DATABASE_PATH=/app/data/twiggy.db \
    AGENT_MODE=auto

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY src ./src
COPY public ./public
COPY data ./data
COPY scripts ./scripts
COPY README.md ARCHITECTURE.md ./

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 8080
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
