FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY mcp-server/ ./mcp-server/
ENTRYPOINT ["node", "mcp-server/index.mjs"]
