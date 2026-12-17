package org.bigbluebutton.api.service;

import java.net.InetAddress;

public record ValidatedUrl(
        String originalUrl,
        String host,
        int port,
        String protocol,
        String path,
        InetAddress[] resolvedAddresses
) {
}
