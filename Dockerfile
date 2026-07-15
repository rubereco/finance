# finance/Dockerfile
FROM node:24-bookworm-slim

# Build deps for better-sqlite3 + bcrypt native modules
RUN apt-get update -qq && apt-get install -y --no-install-recommends \
    python3 build-essential ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install deps separately to leverage cache
COPY package.json package-lock.json* ./
RUN npm install --omit=dev && npm rebuild better-sqlite3 bcrypt

# Copy source
COPY db/ ./db/
COPY lib/ ./lib/
COPY locales/ ./locales/
COPY app/ ./app/
COPY public/ ./public/
COPY scripts/ ./scripts/

# Data dir (volume-mounted at runtime)
RUN mkdir -p /app/data
ENV DB_PATH=/app/data/finance.db
ENV PORT=0.0.0.0:4173
ENV NODE_ENV=production

EXPOSE 4173

# Apply schema + seed categories on first run (idempotent)
CMD ["sh", "-c", "node scripts/migrate.js && node scripts/seed.js && node app/server.js"]
