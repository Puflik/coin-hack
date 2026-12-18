FROM node:24-bookworm-slim

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@10.12.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY server/package*.json server/
RUN if [ -f server/package-lock.json ]; then \
      npm ci --prefix server --omit=dev --no-audit --no-fund; \
    else \
      npm install --prefix server --omit=dev --no-audit --no-fund; \
    fi

COPY contracts/ contracts/
COPY scripts/ scripts/
COPY server/ server/
COPY web/ web/
RUN node scripts/build.mjs \
    && install -d -m 0700 -o node -g node /var/lib/pshik

USER node
ENV PSH_LISTEN=0.0.0.0 PSH_LOCAL_DATA=/var/lib/pshik PORT=4184
EXPOSE 4184
CMD ["node", "scripts/local.mjs"]
