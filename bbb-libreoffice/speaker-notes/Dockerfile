# The BBB LibreOffice image is published for amd64. Use Ubuntu's native
# LibreOffice and UNO Python on arm64 while keeping the same converter entrypoint.
FROM bigbluebutton/bbb-libreoffice:26.8.3.1-20261120-120000 AS base-amd64

FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b AS base-arm64
# hadolint ignore=DL3008
RUN apt-get update \
    && apt-get install -y --no-install-recommends libreoffice-impress python3-uno \
    && ln -s /usr/bin/python3 /usr/lib/libreoffice/program/python \
    && rm -rf /var/lib/apt/lists/*

FROM base-${TARGETARCH}

# Match the fonts installed on package hosts, and prepare the cache for the read-only service.
# hadolint ignore=DL3008
RUN apt-get update \
    && apt-get install -y --no-install-recommends fontconfig \
        fonts-arkpandora fonts-crosextra-carlito fonts-crosextra-caladea \
        fonts-noto fonts-noto-cjk fonts-liberation \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/*

COPY speaker-notes/*.py speaker-notes/convert-with-speaker-notes.sh /opt/bbb-speaker-notes/

USER 998:998
ENTRYPOINT ["/bin/sh", "-c", "exec \"$(dirname \"$(readlink -f /usr/bin/soffice)\")/python\" /opt/bbb-speaker-notes/serve.py"]
