package org.bigbluebutton.api.domain;

import java.util.Vector;

public class Group {

    private String groupId = "";
    private String name = "";
    private Vector<String> usersExtId;

    public Group(String groupId,
                 String name,
                 Vector<String> usersExtId) {
        this.groupId = groupId;
        this.name = name;
        this.usersExtId = usersExtId;
    }

    public String getGroupId() {
        return groupId;
    }

    public String getName() {
        return name;
    }

    public Vector<String> getUsersExtId() {
        return usersExtId;
    }
}