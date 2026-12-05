FROM node:24-alpine
RUN apk add --no-cache git git-daemon ca-certificates && update-ca-certificates
WORKDIR /app
COPY server.mjs /app/server.mjs
CMD ["node", "/app/server.mjs"]
