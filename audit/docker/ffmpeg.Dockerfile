# ffmpeg for the video workflow (audit/video.mjs): converts teams' Drive
# videos to H.264 MP4 for the judge page. Built from a pinned Debian base;
# run with no network, a read-only root and the input mounted read-only.
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
ENTRYPOINT ["ffmpeg"]
