# syntax=docker/dockerfile:1
FROM rust:1-slim-bookworm AS chef
RUN cargo install cargo-chef --locked
WORKDIR /src

FROM chef AS planner
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS builder
COPY --from=planner /src/recipe.json recipe.json
# Dependencies build in their own layer, so a source change reuses it.
# ring provider and rustls-no-provider: no cmake or clang needed (probe P0.7).
RUN cargo chef cook --release --locked -p hub --features bin --recipe-path recipe.json
COPY . .
RUN cargo build --release --locked -p hub --features bin --bin lydrad --bin lydra-cli \
    && mkdir /out \
    && cp target/release/lydrad target/release/lydra-cli /out/

FROM debian:bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/Esi-Abolfazl/Lydra" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.title="lydrad"
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tini tzdata \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /out/lydrad /usr/local/bin/lydrad
COPY --from=builder /out/lydra-cli /usr/local/bin/lydra
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
# LYDRA_CLIENTS keeps hosts.json out of /data, which only lydrad writes (ADR 0002).
ENV LYDRA_HOME=/data \
    HOME=/data/home \
    LYDRA_CLIENTS=/var/lib/lydra-clients \
    LYDRA_REMOTE=1
VOLUME /data
EXPOSE 7878
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
CMD ["lydrad"]
