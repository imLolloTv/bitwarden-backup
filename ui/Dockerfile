FROM oven/bun:alpine

ENV LANG=C.UTF-8 \
    NODE_ENV=production \
    PORT=3000 \
    BACKUPS_DIR=/backups

WORKDIR /app

RUN apk add --no-cache openssl curl

COPY package.json server.ts ./
COPY lib ./lib
COPY public ./public

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1

CMD ["bun", "run", "server.ts"]
