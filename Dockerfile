FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# Cap the build heap so constrained hosts (small LXCs) GC instead of OOM-killing.
ARG BUILD_MAX_HEAP=1536
RUN NODE_OPTIONS=--max-old-space-size=${BUILD_MAX_HEAP} npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV BODY_SIZE_LIMIT=600M
COPY --from=build /app/build ./build
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./
COPY scripts ./scripts
EXPOSE 3000
CMD ["node", "build"]
