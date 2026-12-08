### Set up instructions:

Copy nginx file:
`sudo cp hocuspocus.nginx /usr/share/bigbluebutton/nginx/`

Run the server:
```bash
npm install
./run-dev.sh
```

Restart nginx:
`sudo systemctl restart nginx`

### General features

To upload an initial content use the `/create` parameter `sharedNotesInitialContentJsonUrl` and send an URL that points to the initial content

Shared-notes HTML, PDF, and Markdown exports embed images that belong to the meeting. TXT exports
write an `[image]` marker instead of embedding image data.
The server reads them through `fileUpload.endpoint`; `FILE_UPLOAD_ENDPOINT` overrides that setting.
Both values must be absolute HTTP(S) URLs, or the server stops during startup with a configuration error.
PDF conversion uses `commandExecution.timeout`, which
`BBB_SHARED_NOTES_CONVERSION_TIMEOUT` overrides with a positive number of seconds. Raise this
timeout together with the isolated converter's memory and runtime limits.
