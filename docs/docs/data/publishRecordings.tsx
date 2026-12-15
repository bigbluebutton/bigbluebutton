import React from 'react';

const publishRecordingsEndpointTableData = [
  {
    "name": "recordID",
    "required": true,
    "type": "String",
    "description": (<>A record ID for specify the recordings to apply the publish action. It can be a set of record IDs separated by commas.</>)
  },
  {
    "name": "publish",
    "required": true,
    "type": "Boolean",
    "description": (<>Either <code>true</code> to publish the recording(s), or <code>false</code> to unpublish the recording(s).</>)
  },
  {
    "name": "format",
    "required": false,
    "type": "String",
    "description": (<>Playback format to publish or unpublish, such as <code>presentation</code> or <code>video</code>. It can be a set of formats separated by commas. Formats the recording doesn't have are ignored. When absent, every format is published or unpublished. Added in 4.1.</>)
  }
];

export default publishRecordingsEndpointTableData;
