package org.bigbluebutton.api.util;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collection;
import java.util.Map;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.bigbluebutton.api.MeetingService;
import org.bigbluebutton.api.domain.UserSession;

public class SignedUrlVerifier {
  private static final Pattern SIGNATURE = Pattern.compile("^[0-9a-f]{64}$");
  private final MeetingService meetingService;

  public SignedUrlVerifier(MeetingService meetingService) {
    this.meetingService = meetingService;
  }

  public static final class Verification {
    private final String sessionToken;
    private final UserSession session;

    public Verification(String sessionToken, UserSession session) {
      this.sessionToken = sessionToken;
      this.session = session;
    }

    public String getSessionToken() {
      return sessionToken;
    }

    public UserSession getSession() {
      return session;
    }
  }

  /**
   * Verifies an HMAC-SHA256 message against the session keys of the user in the meeting. The candidates are
   * the sessions among {@code httpSessionTokens}, the tokens of the request's HTTP session. Only when none of
   * them verifies, and the meeting accepts requests without an HTTP session, every session of the user is tried.
   */
  public Verification verifyWithToken(String meetingId, String userId, String signature, String message,
      Collection<String> httpSessionTokens) {
    if (meetingId == null || userId == null || message == null || signature == null
        || !SIGNATURE.matcher(signature).matches()) {
      return null;
    }
    byte[] supplied = hex(signature);
    Verification verified = firstThatSigned(
        meetingService.getUserSessionsFromTokens(meetingId, userId, httpSessionTokens), message, supplied);
    if (verified == null && meetingService.allowsRequestsWithoutSession(meetingId)) {
      verified = firstThatSigned(meetingService.getUserSessionsWithUserId(meetingId, userId), message, supplied);
    }
    return verified;
  }

  private static Verification firstThatSigned(Map<String, UserSession> candidates, String message, byte[] supplied) {
    for (Map.Entry<String, UserSession> entry : candidates.entrySet()) {
      if (MessageDigest.isEqual(hmac(entry.getKey(), message), supplied)) {
        return new Verification(entry.getKey(), entry.getValue());
      }
    }
    return null;
  }

  private static byte[] hmac(String key, String message) {
    try {
      Mac mac = Mac.getInstance("HmacSHA256");
      mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
      return mac.doFinal(message.getBytes(StandardCharsets.UTF_8));
    } catch (Exception error) {
      throw new IllegalStateException("Unable to calculate signed URL", error);
    }
  }

  private static byte[] hex(String value) {
    byte[] output = new byte[value.length() / 2];
    for (int index = 0; index < output.length; index += 1) {
      output[index] = (byte) Integer.parseInt(value.substring(index * 2, index * 2 + 2), 16);
    }
    return output;
  }
}
