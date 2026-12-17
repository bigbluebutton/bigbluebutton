package org.bigbluebutton.api.domain;

public class RegisteredUser {
    public final String authToken;
    public final String userId;
    public final Long registeredOn;

    private String guestStatus;
    private Boolean excludeFromDashboard;
    private String enforceLayout;
    private String logoutUrl;

    public RegisteredUser(String authToken, String userId, String guestStatus, Boolean excludeFromDashboard,
                          String enforceLayout, String logoutUrl) {
        this.authToken = authToken;
        this.userId = userId;
        this.guestStatus = guestStatus;
        this.excludeFromDashboard = excludeFromDashboard;
        this.enforceLayout = enforceLayout;
        this.logoutUrl = logoutUrl;

        this.registeredOn = System.currentTimeMillis();
    }

    public void setGuestStatus(String status) {
        this.guestStatus = status;
    }
}
