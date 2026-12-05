FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
USER node
EXPOSE 3000
CMD ["sh", "-c", "node scripts/init-schema.js && node scripts/seed-demo.js && npm start"]
