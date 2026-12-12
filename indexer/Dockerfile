FROM node:20-alpine
WORKDIR /app
COPY indexer/package*.json ./
RUN npm ci
COPY indexer/ ./
# indexer imports src/lib/cex/client and prisma schema from root
COPY src/lib/cex/ ./src/lib/cex/
COPY prisma/schema.prisma ./prisma/schema.prisma
RUN npm run build
CMD ["npm", "start"]
