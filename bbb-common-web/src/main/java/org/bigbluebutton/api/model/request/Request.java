package org.bigbluebutton.api.model.request;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.Set;

public interface Request {

    void populateFromParamsMap(Map<String, String[]> params);
    void convertParamsFromString();
    Set<String> getSupportedContentTypes();
    HttpServletRequest getServletRequest();
}
