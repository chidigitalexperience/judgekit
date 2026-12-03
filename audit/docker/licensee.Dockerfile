# licensee (GitHub's licence detector) has no published image; this builds one
# from a pinned Ruby base. Used by audit/scan.mjs as judgekit-licensee.
FROM ruby:3.3-slim@sha256:cda9dadf8f3f78c2e0021dc2932170ddf461ff1269ab96e0f931320a315c7b7c AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake pkg-config \
 && gem install --no-document licensee -v 10.1.0

FROM ruby:3.3-slim@sha256:cda9dadf8f3f78c2e0021dc2932170ddf461ff1269ab96e0f931320a315c7b7c
COPY --from=build /usr/local/bundle /usr/local/bundle
ENTRYPOINT ["licensee"]
