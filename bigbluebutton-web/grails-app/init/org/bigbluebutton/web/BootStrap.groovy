package org.bigbluebutton.web

import org.springframework.beans.factory.annotation.Value

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

class BootStrap {

    private static final String API_SENTINEL = 'CHANGE_ME_API_SECRET'
    private static final String RETIRED_DEFAULT_SHA256 = 'f85c8c2934b5a89cea99f26c887ecef1216d900e8652bba4ac9a7982d68ec96a'

    @Value('${securitySalt:}')
    String securitySalt

    // No longer used: bbb-web makes a new page-token key each time it starts (PageTokenKey).
    // Read only to say so when they are still set.
    @Value('${pageTokenSecret:}')
    String pageTokenSecret

    @Value('${beans.presentationService.pageTokenSecret:}')
    String presentationServicePageTokenSecret

    String retiredDefaultSha256 = RETIRED_DEFAULT_SHA256

    def init = { servletContext ->
        if (isUnusable(securitySalt, API_SENTINEL)) {
            throw new IllegalStateException(
                'Refusing to start with an unusable API secret. ' +
                'Run bbb-conf --setsecret to set securitySalt in /etc/bigbluebutton/bbb-web.properties, ' +
                'then restart bbb-web.'
            )
        }
        [
            'pageTokenSecret': pageTokenSecret,
            'beans.presentationService.pageTokenSecret': presentationServicePageTokenSecret
        ].each { key, value ->
            if (value) {
                log.warn(key + ' is set but no longer used: bbb-web makes a new presentation ' +
                    'page-token key each time it starts. Remove it from /etc/bigbluebutton/bbb-web.properties.')
            }
        }
    }
    def destroy = {
    }

    private boolean isUnusable(String value, String sentinel) {
        !value || value == sentinel || sha256(value) == retiredDefaultSha256
    }

    private static String sha256(String value) {
        MessageDigest.getInstance('SHA-256')
            .digest(value.getBytes(StandardCharsets.UTF_8))
            .encodeHex()
            .toString()
    }
}
