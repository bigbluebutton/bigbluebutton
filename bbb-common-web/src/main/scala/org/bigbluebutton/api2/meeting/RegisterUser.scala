package org.bigbluebutton.api2.meeting

case class RegisterUser(meetingId: String, intUserId: String, name: String, firstName: String, lastName: String, role: String,
                        extUserId: String, authToken: String, sessionToken: String, avatarURL: String, webcamBackgroundURL: String,
                        bot: Boolean, guest: Boolean, authed: Boolean, guestStatus: String, excludeFromDashboard: Boolean,
                        enforceLayout: String, logoutUrl: String, joinRequestMetadata: Map[String, String], userMetadata: Map[String, String])
