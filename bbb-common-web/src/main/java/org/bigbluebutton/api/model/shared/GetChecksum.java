package org.bigbluebutton.api.model.shared;

import org.bigbluebutton.api.model.constraint.GetChecksumConstraint;
import org.bigbluebutton.api.util.ParamsUtil;

@GetChecksumConstraint(groups = ChecksumValidationGroup.class)
public class GetChecksum extends Checksum {
    
    private String queryString;

    public GetChecksum(String apiCall, String checksum, String queryString) {
        super(apiCall, checksum);
        this.queryString = ParamsUtil.sanitizeString(queryString);
        removeChecksumFromQueryString();
    }

    private void removeChecksumFromQueryString() {
        queryStringWithoutChecksum = queryString;
        queryStringWithoutChecksum = queryStringWithoutChecksum.replace("&checksum=" + checksum, "");
        queryStringWithoutChecksum = queryStringWithoutChecksum.replace("checksum=" + checksum + "&", "");
        queryStringWithoutChecksum = queryStringWithoutChecksum.replace("checksum=" + checksum, "");
    }
}
