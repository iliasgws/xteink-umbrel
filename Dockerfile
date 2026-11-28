# syntax=docker/dockerfile:1.7
ARG NODE_IMAGE=node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
FROM ${NODE_IMAGE}

WORKDIR /app
COPY xteink-order-tracker/tracker.mjs xteink-order-tracker/server.mjs ./

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    POLL_MINUTES=30

EXPOSE 3000
VOLUME ["/data"]
USER 1000:1000

CMD ["node", "server.mjs"]
