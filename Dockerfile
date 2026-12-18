# The API image Render runs, with Chrome inside for PDFs (PDF_RENDERER=chromium).
# Build and run it locally to test exactly what production runs:
#   docker build -t sl-core .
#   docker run --env-file .env -e NODE_ENV=production -p 5000:5000 sl-core

# ---- Build: compile TypeScript and generate the Prisma client ----------------
FROM node:22-bookworm-slim AS build
WORKDIR /app
# Chrome isn't needed to compile
ENV PUPPETEER_SKIP_DOWNLOAD=true
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY prisma ./prisma
COPY src ./src
RUN npm run build

# ---- Run ------------------------------------------------------------------------
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
  PDF_RENDERER=chromium \
  # Inside the app folder, so it's part of the image and readable by the app user
  PUPPETEER_CACHE_DIR=/app/.cache/puppeteer \
  # Servers render with chrome-headless-shell (see src/documents/renderer.ts):
  # skip downloading full Chrome
  PUPPETEER_CHROME_SKIP_DOWNLOAD=true \
  CHROMIUM_HEADLESS_SHELL=true \
  # Containers (Render's too) block the kernel feature Chrome's own sandbox
  # needs. What still contains a render: no JavaScript, every network request
  # refused, HTML we generated and escaped, a time limit, and a non-root user
  # inside a container. See src/documents/renderer.ts
  CHROMIUM_NO_SANDBOX=true

# OpenSSL for Prisma; unzip to unpack Chrome
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl unzip ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Production dependencies only; Puppeteer's install downloads the Chrome build
# it was tested with
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# The system libraries that Chrome needs (Puppeteer knows the list)
RUN apt-get update \
  && npx puppeteer browsers install chrome-headless-shell --install-deps \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/dist ./dist
COPY --from=build /app/generated ./generated
COPY prisma ./prisma

# Not root: a compromised Chrome page or Node process owns as little as
# possible. The app's files stay root-owned: readable, not writable, by it
USER node

EXPOSE 5000
CMD ["node", "dist/index.js"]
