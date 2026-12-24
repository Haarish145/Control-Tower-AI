FROM node:24-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY db ./db
COPY srv ./srv
COPY app ./app
COPY data ./data
COPY test-vectors ./test-vectors

RUN mkdir -p /app/database \
  && ./node_modules/.bin/cds deploy --to sqlite:/app/database/application.sqlite

FROM node:24-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY db ./db
COPY srv ./srv
COPY app ./app
COPY data ./data
COPY test-vectors ./test-vectors
COPY start-render.mjs ./
COPY phase20-concurrency-isolated-test.cjs phase20-replay-isolated-test.cjs ./
COPY migrate-receipt-inbox.cjs ./
COPY migrate-admin-operations.cjs ./
COPY migrate-postgres-sidecars.mjs ./
COPY --from=build /app/database ./database

ENV PORT=4004
ENV NODE_ENV=production
EXPOSE 4004

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node","-e","const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/app/database/application.sqlite',{readOnly:true});const ready=db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get('table','cds_outbox_Messages');db.close();if(!ready)process.exit(1)"]

CMD ["npm","start","--","--port","4004"]
