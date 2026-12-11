FROM bigbluebutton/bbb-libreoffice:26.8.3.1-20261120-120000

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
