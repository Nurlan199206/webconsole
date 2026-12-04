FROM node:24-alpine AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY frontend/ ./
RUN npm run build

FROM golang:1.27-alpine AS backend
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
COPY --from=frontend /src/backend/web/dist ./web/dist
RUN CGO_ENABLED=0 go build -tags timetzdata -trimpath -ldflags="-s -w" -o /out/webconsole . && mkdir /out/data

# The API server needs -ca-file (mounted from the cluster when deployed in it).
FROM scratch
COPY --from=backend /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=backend /out/webconsole /webconsole
COPY --from=backend --chown=65532:65532 /out/data /data
USER 65532:65532
ENV WEBCONSOLE_LISTEN=0.0.0.0:9000 WEBCONSOLE_DATA_DIR=/data
EXPOSE 9000
ENTRYPOINT ["/webconsole"]
