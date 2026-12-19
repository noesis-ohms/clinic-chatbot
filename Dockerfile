# Dashboard image. The chat log lives in the /app/data volume.
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY agents ./agents
COPY public ./public
COPY src ./src
COPY faq.md faq-*.md gaya.md ./
RUN mkdir -p data && chown node:node data
USER node
ENV HOST=0.0.0.0 PORT=3001
EXPOSE 3001
CMD ["node", "src/dashboard.ts"]
