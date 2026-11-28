# Server part of the network-scan extension. Build the bundle first: `npm run build:server`.
# Atlas runs it non-root with a read-only root filesystem; it only needs to listen on $PORT.
FROM gcr.io/distroless/nodejs24-debian12:nonroot
WORKDIR /app
COPY atlas-extension.json ./
COPY dist/server/index.mjs ./server.mjs
ENV PORT=8080
EXPOSE 8080
CMD ["server.mjs"]
