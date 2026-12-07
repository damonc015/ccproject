FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NODE_ENV=development HOST=0.0.0.0
EXPOSE 3001
CMD ["sh", "-c", "npm run db:seed && npm run dev"]
