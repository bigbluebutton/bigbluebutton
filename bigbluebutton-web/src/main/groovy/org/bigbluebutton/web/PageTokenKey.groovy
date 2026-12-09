package org.bigbluebutton.web

import java.security.SecureRandom

/**
 * The key bbb-web signs presentation page tokens with when a conversion
 * finishes, and checks them with when a slide is requested. A new one is
 * made each time bbb-web starts: a page token is only checked for a session
 * of the bbb-web that issued it, and sessions don't outlive bbb-web.
 */
class PageTokenKey {

  private static final int KEY_BYTES = 32

  static String generate() {
    byte[] key = new byte[KEY_BYTES]
    new SecureRandom().nextBytes(key)
    return key.encodeHex().toString()
  }
}
