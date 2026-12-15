package org.bigbluebutton.api.model.request;

import org.bigbluebutton.api.model.constraint.ContentTypeConstraint;
import org.bigbluebutton.api.model.shared.Checksum;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;

@ContentTypeConstraint
public class SimpleRequest extends RequestWithChecksum {

    public SimpleRequest(Checksum checksum, HttpServletRequest servletRequest) {
        super(checksum, servletRequest);
    }

    @Override
    public void populateFromParamsMap(Map<String, String[]> params) {}
}
