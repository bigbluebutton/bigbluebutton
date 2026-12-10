FROM bigbluebutton/bbb-libreoffice:26.8.3.1-20261120-120000

COPY speaker-notes/*.py speaker-notes/convert-with-speaker-notes.sh /opt/bbb-speaker-notes/

USER 998:998
ENTRYPOINT ["/bin/sh", "-c", "exec \"$(dirname \"$(readlink -f /usr/bin/soffice)\")/python\" /opt/bbb-speaker-notes/serve.py"]
