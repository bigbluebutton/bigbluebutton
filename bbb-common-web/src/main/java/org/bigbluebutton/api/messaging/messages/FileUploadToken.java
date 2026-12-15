package org.bigbluebutton.api.messaging.messages;

import java.util.List;

public class FileUploadToken implements IMessage {
  public final String token;
  public final String meetingId;
  public final String userId;
  public final String surface;
  public final List<String> groups;
  public final long createdAt;

  public FileUploadToken(String token, String meetingId, String userId, String surface, List<String> groups) {
    this(token, meetingId, userId, surface, groups, System.currentTimeMillis());
  }

  public FileUploadToken(String token, String meetingId, String userId, String surface,
                         List<String> groups, long createdAt) {
    this.token = token;
    this.meetingId = meetingId;
    this.userId = userId;
    this.surface = surface;
    this.groups = List.copyOf(groups);
    this.createdAt = createdAt;
  }
}
