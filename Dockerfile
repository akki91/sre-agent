FROM node:20-alpine AS builder

WORKDIR /app

# Install dependencies for native modules
RUN apk add --no-cache python3 make g++ git

# Copy package files
COPY package*.json ./
COPY prisma ./prisma/

# Install dependencies
RUN npm ci

# Generate Prisma client
RUN npx prisma generate

# Copy source
COPY tsconfig.json ./
COPY src ./src

# Build
RUN npm run build

# Development image (includes devDependencies)
FROM builder AS development

WORKDIR /app

# Install git and OpenSSL for Prisma
RUN apk add --no-cache git openssl

# Regenerate Prisma client for Alpine with OpenSSL
RUN npx prisma generate

# Create repos directory
RUN mkdir -p /app/repos

EXPOSE 3000

CMD ["npm", "run", "dev"]

# Production image
FROM node:20-alpine AS production

WORKDIR /app

# Install git for repo operations
RUN apk add --no-cache git

# Copy package files and install production deps
COPY package*.json ./
COPY prisma ./prisma/
RUN npm ci --omit=dev

# Copy Prisma client from builder (avoids version mismatch with npx)
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma/client ./node_modules/@prisma/client

# Copy built files
COPY --from=builder /app/dist ./dist

# Create repos directory for cloning
RUN mkdir -p /app/repos

# Create non-root user
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001 -G nodejs && \
    chown -R nodejs:nodejs /app

USER nodejs

EXPOSE 3000

CMD ["node", "dist/index.js"]
