import React from 'react';

const deleteRecordingsEndpointTableData = [
    {
        "name": "recordID",
        "required": true,
        "type": "String",
        "description": (<>A record ID for specify the recordings to delete. It can be a set of record IDs separated by commas.</>)
    },
    {
        "name": "format",
        "required": false,
        "type": "String",
        "description": (<>Playback format to delete, such as <code>presentation</code> or <code>video</code>. It can be a set of formats separated by commas. Formats the recording doesn't have are ignored. When absent, every format is deleted. Added in 4.1.</>)
    }
];

export default deleteRecordingsEndpointTableData;
