# Build the React screens with dev dependencies, then ship only runtime dependencies.
FROM node:22-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps ./apps
COPY packages ./packages
RUN npm ci && npm run build:web

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
COPY --from=web /app/apps/web-react/dist ./apps/web-react/dist
USER node
EXPOSE 3000
CMD ["sh", "-c", "node scripts/init-schema.js && npm start"]
