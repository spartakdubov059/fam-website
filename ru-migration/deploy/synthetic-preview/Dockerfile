FROM mirror.gcr.io/library/node@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
WORKDIR /app
COPY app/backend/ app/backend/
COPY app/web/ app/web/
COPY deploy/synthetic-preview/ deploy/synthetic-preview/
RUN npm ci --prefix app/backend --omit=dev --no-audit --no-fund && npm cache clean --force
ENV NODE_ENV=production
USER node
EXPOSE 8080
CMD ["node", "deploy/synthetic-preview/server.mjs"]
