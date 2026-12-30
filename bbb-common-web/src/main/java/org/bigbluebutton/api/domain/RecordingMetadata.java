package org.bigbluebutton.api.domain;

import java.util.Map;

import org.bigbluebutton.api2.domain.RecMeta;

public class RecordingMetadata {

  // The recording states bbb-web filters on and moves recordings to.
  public static final String STATE_PROCESSING = "processing";
  public static final String STATE_PROCESSED = "processed";
  public static final String STATE_PUBLISHED = "published";
  public static final String STATE_UNPUBLISHED = "unpublished";
  public static final String STATE_DELETED = "deleted";

  private RecMeta recMeta;

  public void setRecMeta(RecMeta rm) {
    recMeta = rm;
  }

  public RecMeta getRecMeta() {
    return recMeta;
  }

  public void setState(String state) {
    recMeta = recMeta.setState(state);
  }

  public void setPublished(boolean published) {
    recMeta = recMeta.setPublished(published);
  }

  public void setMeta(Map<String, String> meta) {
    recMeta = recMeta.setRecMeta(meta);
  }

  public java.util.Map<String, String> getMeta() {
    return recMeta.getRecMeta();
  }
}
