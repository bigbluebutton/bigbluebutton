# Build stage only: publishes bbb-common-web to ~/.m2 for the bbb-web build.
FROM bbb-common-message

WORKDIR /bbb-common-web

COPY . .

RUN --mount=type=cache,target=/home/sbtuser/.cache,sharing=locked \
    --mount=type=cache,target=/home/sbtuser/.sbt/boot,sharing=locked \
    ./deploy.sh
