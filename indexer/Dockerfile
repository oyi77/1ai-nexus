FROM node:20-alpine
WORKDIR /app
COPY indexer/package*.json ./
RUN npm ci
COPY indexer/ ./
# indexer bundles its CEX client; prisma schema comes from root
COPY prisma/schema.prisma ./prisma/schema.prisma
RUN npm run build
CMD ["npm", "start"]
