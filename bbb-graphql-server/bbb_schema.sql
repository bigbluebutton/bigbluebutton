--unaccent will be used to create nameSortable
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE OR REPLACE FUNCTION immutable_lower_unaccent(text)
				RETURNS text AS $$
				SELECT lower(unaccent('unaccent', $1))
				$$ LANGUAGE SQL IMMUTABLE;

--remove_emojis will be used to create nameSortable
CREATE OR REPLACE FUNCTION remove_emojis(text) RETURNS text AS $$
DECLARE
    input_string ALIAS FOR $1;
    output_string text;
BEGIN
    output_string := regexp_replace(input_string, '[^\u0000-\uFFFF]', '', 'g');
    RETURN output_string;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

-- ========== Meeting tables

create unlogged table "meeting" (
	"meetingId"	varchar(100) primary key,
	"extId" 	text,
	"name" text,
	"isBreakout" boolean,
	"disabledFeatures" varchar[],
	"meetingCameraCap" integer,
	"maxPinnedCameras" integer,
	"cameraBridge" varchar(30),
	"screenShareBridge" varchar(30),
	"audioBridge" varchar(30),
	"notifyRecordingIsOn" boolean,
	"notifyRecordingAppend" text,
	"presentationUploadExternalDescription" text,
	"presentationUploadExternalUrl" text,
	"learningDashboardAccessToken" varchar(100),
	"loginUrl" text,
	"logoutUrl" text,
	"customLogoUrl" text,
    "customDarkLogoUrl" text,
	"bannerText" text,
	"bannerColor" varchar(50),
	"createdTime" bigint,
	"durationInSeconds" integer,
	"endWhenNoModerator"        boolean,
    "endWhenNoModeratorDelayInMinutes" integer,
	"endedAt" timestamp with time zone,
	"endedReasonCode" varchar(200),
	"endedBy" varchar(50),
	"roomMode" varchar(32) default '',
	-- The room as created, kept so a room mode switch can bring back what the previous mode set.
	"roomBaseSettings" jsonb,
	-- The pre-flight pre-selects this mode before the join. Nothing applies it, so
	-- roomMode stays empty until a mode is applied.
	-- A column of its own: it is readable before the join, roomBaseSettings is not.
	"roomModeOnCreate" varchar(32) default '',
	-- The features a moderator turned off or back on during the session, one boolean
	-- per disabledFeatures value, all of them always present. Only restricts: a feature
	-- in disabledFeatures stays off whatever it says. Readable before the join.
	"roomConfig" jsonb
);
ALTER TABLE "meeting" ADD COLUMN "createdAt" timestamp with time zone GENERATED ALWAYS AS (to_timestamp("createdTime"::double precision / 1000)) STORED;
ALTER TABLE "meeting" ADD COLUMN "ended" boolean GENERATED ALWAYS AS ("endedAt" is not null) STORED;

create index "idx_meeting_extId" on "meeting"("extId");

-- complementary props when the meeting is a breakout room
create unlogged table "meeting_breakoutRoomProps" (
	"meetingId" 		    varchar(100) primary key references "meeting"("meetingId") ON DELETE CASCADE,
    "parentMeetingId"       varchar(100),
    "sequence"              integer,
    "freeJoin"              boolean,
    "breakoutRooms"         varchar[],
    "record"                boolean,
    "privateChatEnabled"    boolean,
    "captureNotes"          boolean,
    "captureSlides"         boolean,
    "captureNotesFilename"  text,
    "captureSlidesFilename" text
);
create view "v_meeting_breakoutPolicies" as select * from "meeting_breakoutRoomProps";

create unlogged table "meeting_recordingPolicies" (
	"meetingId" 		        varchar(100) primary key references "meeting"("meetingId") ON DELETE CASCADE,
	"record"                    boolean,
	"autoStartRecording"        boolean,
	"allowStartStopRecording"   boolean,
	"keepEvents"                boolean
);
create view "v_meeting_recordingPolicies" as select * from "meeting_recordingPolicies";

create unlogged table "meeting_recording" (
	"meetingId" varchar(100) references "meeting"("meetingId") ON DELETE CASCADE,
    "startedAt" timestamp with time zone,
    "startedBy" varchar(50),
    "stoppedAt" timestamp with time zone,
    "stoppedBy" varchar(50),
    "recordedTimeInSeconds" integer,
    CONSTRAINT "meeting_recording_pkey" PRIMARY KEY ("meetingId","startedAt")
);

--Set recordedTimeInSeconds when stoppedAt is updated
CREATE OR REPLACE FUNCTION "update_meeting_recording_trigger_func"() RETURNS TRIGGER AS $$
BEGIN
    NEW."recordedTimeInSeconds" := CASE WHEN NEW."startedAt" IS NULL OR NEW."stoppedAt" IS NULL THEN 0
                                    ELSE EXTRACT(EPOCH FROM (NEW."stoppedAt" - NEW."startedAt"))
                                    END;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "update_meeting_recording_trigger" BEFORE UPDATE OF "stoppedAt" ON "meeting_recording"
    FOR EACH ROW EXECUTE FUNCTION "update_meeting_recording_trigger_func"();


--ALTER TABLE "meeting_recording" ADD COLUMN "recordedTimeInSeconds" integer GENERATED ALWAYS AS
--(CASE WHEN "startedAt" IS NULL OR "stoppedAt" IS NULL THEN 0 ELSE EXTRACT(EPOCH FROM ("stoppedAt" - "startedAt")) END) STORED;

CREATE VIEW v_meeting_recording AS
SELECT
    r."meetingId",
    r."startedAt",
    r."startedBy",
    r."stoppedAt",
    r."stoppedBy",
    COALESCE(r."previousRecordedTimeInSeconds", 0) AS "previousRecordedTimeInSeconds",
    CASE
        WHEN r."startedAt" IS NULL THEN false
        WHEN r."stoppedAt" IS NULL THEN true
        ELSE r."startedAt" > r."stoppedAt"
    END AS "isRecording"
FROM (
    SELECT
        mr."meetingId",
        mr."startedAt",
        mr."startedBy",
        mr."stoppedAt",
        mr."stoppedBy",
        SUM(mr."recordedTimeInSeconds") OVER (PARTITION BY mr."meetingId") AS "previousRecordedTimeInSeconds",
        ROW_NUMBER() OVER (PARTITION BY mr."meetingId" ORDER BY mr."startedAt" DESC) AS rn
    FROM "meeting_recording" mr
) r
where r.rn = 1;

create unlogged table "meeting_welcome" (
	"meetingId" varchar(100) primary key references "meeting"("meetingId") ON DELETE CASCADE,
	"welcomeMsg" text,
	"welcomeMsgForModerators" text
);

create unlogged table "meeting_voice" (
	"meetingId" 		varchar(100) primary key references "meeting"("meetingId") ON DELETE CASCADE,
	"telVoice" varchar(100),
	"voiceConf" varchar(100),
	"dialNumber" varchar(100),
	"muteOnStart" boolean
);
create view "v_meeting_voiceSettings" as select * from meeting_voice;

create unlogged table "meeting_usersPolicies" (
	"meetingId" 		varchar(100) primary key references "meeting"("meetingId") ON DELETE CASCADE,
    "maxUsers"                     integer,
    "maxUserConcurrentAccesses"    integer,
    "webcamsOnlyForModerator"      boolean,
    "multiUserWhiteboardEnabled"   boolean,
    "userCameraCap"                integer,
    "guestPolicy"                  varchar(100),
    "guestLobbyMessage"            text,
    "meetingLayout"                varchar(100),
    "allowModsToUnmuteUsers"       boolean,
    "requireUserConsentBeforeUnmuting"     boolean,
    "allowModsToEjectCameras"      boolean,
    "allowModsToRequestCameraShare" boolean,
    "authenticatedGuest"           boolean,
    "allowPromoteGuestToModerator" boolean
);

CREATE OR REPLACE VIEW "v_meeting_usersPolicies" AS
SELECT "meeting_usersPolicies"."meetingId",
    "meeting_usersPolicies"."maxUsers",
    "meeting_usersPolicies"."maxUserConcurrentAccesses",
    "meeting_usersPolicies"."webcamsOnlyForModerator",
    "meeting_usersPolicies"."multiUserWhiteboardEnabled",
    "meeting_usersPolicies"."userCameraCap",
    "meeting_usersPolicies"."guestPolicy",
    "meeting_usersPolicies"."guestLobbyMessage",
    "meeting_usersPolicies"."meetingLayout",
    "meeting_usersPolicies"."allowModsToUnmuteUsers",
    "meeting_usersPolicies"."requireUserConsentBeforeUnmuting",
    "meeting_usersPolicies"."allowModsToEjectCameras",
    "meeting_usersPolicies"."allowModsToRequestCameraShare",
    "meeting_usersPolicies"."authenticatedGuest",
    "meeting_usersPolicies"."allowPromoteGuestToModerator",
    "meeting"."isBreakout" is false "moderatorsCanMuteAudio",
    "meeting"."isBreakout" is false and "meeting_usersPolicies"."allowModsToUnmuteUsers" is true "moderatorsCanUnmuteAudio"
   FROM "meeting_usersPolicies"
   JOIN "meeting" using("meetingId");

create unlogged table "meeting_lockSettings" (
	"meetingId"              varchar(100) primary key references "meeting"("meetingId") ON DELETE CASCADE,
    "disableCam"             boolean,
    "disableMic"             boolean,
    "disablePrivateChat"     boolean,
    "disablePublicChat"      boolean,
    "disableNotes"           boolean,
    "hideUserList"           boolean,
    "lockOnJoin"             boolean,
    "lockOnJoinConfigurable" boolean,
    "hideViewersCursor"      boolean,
    "hideViewersAnnotation"  boolean,
    "presenterPolicy"        varchar(50) DEFAULT 'requireApproval' NOT NULL
);

CREATE OR REPLACE VIEW "v_meeting_lockSettings" AS
SELECT
	mls."meetingId",
	mls."disableCam",
	mls."disableMic",
	mls."disablePrivateChat",
	mls."disablePublicChat",
	mls."disableNotes",
	mls."hideUserList",
	mls."hideViewersCursor",
	mls."hideViewersAnnotation",
	mls."presenterPolicy",
	mls."lockOnJoin",
    mls."lockOnJoinConfigurable",
	mup."webcamsOnlyForModerator",
	CASE WHEN
	mls."disableCam" IS TRUE THEN TRUE
	WHEN mls."disableMic"  IS TRUE THEN TRUE
	WHEN mls."disablePrivateChat"  IS TRUE THEN TRUE
	WHEN mls."disablePublicChat"  IS TRUE THEN TRUE
	WHEN mls."disableNotes"  IS TRUE THEN TRUE
	WHEN mls."hideUserList"  IS TRUE THEN TRUE
	WHEN mls."hideViewersCursor"  IS TRUE THEN TRUE
	WHEN mls."hideViewersAnnotation"  IS TRUE THEN TRUE
	WHEN mls."presenterPolicy" = 'moderatorOnly' THEN TRUE
	WHEN mup."webcamsOnlyForModerator"  IS TRUE THEN TRUE
	ELSE FALSE
	END "hasActiveLockSetting"
FROM meeting m
JOIN "meeting_lockSettings" mls ON mls."meetingId" = m."meetingId"
JOIN "meeting_usersPolicies" mup ON mup."meetingId" = m."meetingId";

create unlogged table "meeting_clientSettings" (
	"meetingId" 		varchar(100) primary key references "meeting"("meetingId") ON DELETE CASCADE,
    "clientSettingsJson"    jsonb
);

CREATE VIEW "v_meeting_clientSettings" AS SELECT * FROM "meeting_clientSettings";

create view "v_meeting_clientPluginSettings" as
select "meetingId",
       plugin->>'name' as "name",
       (plugin->>'settings')::jsonb as "settings"
from (
    select "meetingId", jsonb_array_elements("clientSettingsJson"->'public'->'plugins') AS plugin
    from "meeting_clientSettings"
) settings;

create unlogged table "meeting_group" (
	"meetingId"  varchar(100) references "meeting"("meetingId") ON DELETE CASCADE,
    "groupId"    text,
    "groupIndex" integer,
    "name"       text,
    "usersExtId" varchar[],
    CONSTRAINT "meeting_group_pkey" PRIMARY KEY ("meetingId","groupId")
);
create view "v_meeting_group" as select * from meeting_group;

-- ========== User tables

CREATE UNLOGGED TABLE "user" (
    "meetingId" varchar(100) references "meeting"("meetingId") ON DELETE CASCADE,
	"userId" varchar(50) NOT NULL,
	"extId" text,
	"name" text,
	"firstName" text,
	"lastName" text,
	"role" varchar(20),
	"avatar" text,
    "webcamBackground" text,
	"color" varchar(7),
    "authToken" varchar(50),
    "authed" bool,
    "joined" bool,
    "firstJoinedAt" timestamp with time zone,
    "joinErrorCode" varchar(50),
    "joinErrorMessage" varchar(400),
    "banned" bool,
    "loggedOut" bool,  -- when user clicked Leave meeting button
    "bot" bool, -- used to flag au
    "guest" bool, --used for dialIn
    "guestStatus" varchar(50),
    "registeredOn" bigint,
    "excludeFromDashboard" bool,
    "enforceLayout" varchar(50),
    "logoutUrl" text,
    --columns of user state below
    "raiseHand" bool default false,
    "raiseHandTime" timestamp with time zone,
    "away" bool default false,
    "awayTime" timestamp with time zone,
	"reactionEmoji" varchar(25),
	"reactionEmojiTime" timestamp with time zone,
	"guestStatusSetByModerator" varchar(50),
	"guestLobbyMessage" text,
	"mobile" bool,
	"clientType" varchar(50),
	"transferredFromParentMeeting" bool default false, --when a user join in breakoutRoom only in audio
	"disconnected" bool default false, -- this is the old leftFlag (that was renamed), set when the user just closed the client
	"expired" bool default false, -- when it is been some time the user is disconnected
	"ejected" bool,
	"ejectReason" varchar(255),
	"ejectReasonCode" varchar(50),
	"ejectedByModerator" varchar(50),
	"presenter" bool,
	"pinned" bool,
	"pinnedTime" timestamp with time zone,
	"locked" bool,
	"speechLocale" varchar(255),
	"captionLocale" varchar(255),
	"inactivityWarningDisplay" bool default FALSE,
	"inactivityWarningTimeoutSecs" numeric,
    "requestedUnmuteByMod" bool default FALSE,
    "requestedCameraByMod" bool default FALSE,
	"hasDrawPermissionOnCurrentPage" bool default FALSE,
	"whiteboardWriteAccess" bool default FALSE,
	"echoTestRunningAt" timestamp with time zone,
	"requestedPresenter" boolean default FALSE,
	"lastFloorTime" varchar(25), --replicated from user_voice via trigger
	"camerasCount" integer default 0, --maintained from user_camera via trigger
	CONSTRAINT "user_pkey" PRIMARY KEY ("meetingId","userId"),
	FOREIGN KEY ("meetingId", "guestStatusSetByModerator") REFERENCES "user"("meetingId","userId") ON DELETE SET NULL
);
CREATE INDEX "idx_user_pk_reverse" on "user"("userId", "meetingId");
CREATE INDEX "idx_user_meetingId_extId" ON "user"("meetingId", "extId");

-- user (on update raiseHand, away or pinned: set new time)
CREATE OR REPLACE FUNCTION update_user_raiseHand_away_pinned_time_trigger_func()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."raiseHand" IS DISTINCT FROM OLD."raiseHand" THEN
        IF NEW."raiseHand" is false THEN
            NEW."raiseHandTime" := NULL;
        ELSE
            NEW."raiseHandTime" := NOW();
        END IF;
    END IF;
    IF NEW."away" IS DISTINCT FROM OLD."away" THEN
        IF NEW."away" is false THEN
            NEW."awayTime" := NULL;
        ELSE
            NEW."awayTime" := NOW();
        END IF;
    END IF;
    IF NEW."pinned" IS DISTINCT FROM OLD."pinned" THEN
        IF NEW."pinned" is true THEN
            NEW."pinnedTime" := NOW();
        ELSE
            NEW."pinnedTime" := NULL;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER update_user_raiseHand_away_pinned_time_trigger BEFORE UPDATE OF "raiseHand", "away", "pinned" ON "user"
    FOR EACH ROW EXECUTE FUNCTION update_user_raiseHand_away_pinned_time_trigger_func();


COMMENT ON COLUMN "user"."disconnected" IS 'This column is set true when the user closes the window or his with the server is over';
COMMENT ON COLUMN "user"."expired" IS 'This column is set true after 10 seconds with disconnected=true';
COMMENT ON COLUMN "user"."loggedOut" IS 'This column is set to true when the user click the button to Leave meeting';

--Virtual columns isDialIn, isModerator, currentlyInMeeting, isWaiting, isAllowed, isDenied
ALTER TABLE "user" ADD COLUMN "isDialIn" boolean GENERATED ALWAYS AS ("clientType" = 'dial-in-user') STORED;
ALTER TABLE "user" ADD COLUMN "isWaiting" boolean GENERATED ALWAYS AS ("guestStatus" = 'WAIT') STORED;
ALTER TABLE "user" ADD COLUMN "isAllowed" boolean GENERATED ALWAYS AS ("guestStatus" = 'ALLOW') STORED;
ALTER TABLE "user" ADD COLUMN "isDenied" boolean GENERATED ALWAYS AS ("guestStatus" = 'DENY') STORED;
ALTER TABLE "user" ADD COLUMN "registeredAt" timestamp with time zone GENERATED ALWAYS AS (to_timestamp("registeredOn"::double precision / 1000)) STORED;

CREATE INDEX "idx_user_waiting" ON "user"("meetingId", "userId") where "isWaiting" is true;


--Populate column `firstJoinedAt` to register if the user has joined in the meeting (once column `joined` turn false when user leaves)
CREATE OR REPLACE FUNCTION "set_user_firstJoinedAt_trigger_func"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."joined" is true AND NEW."firstJoinedAt" IS NULL THEN
        NEW."firstJoinedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "set_user_firstJoinedAt_ins_trigger"
BEFORE INSERT ON "user"
FOR EACH ROW
EXECUTE FUNCTION "set_user_firstJoinedAt_trigger_func"();

CREATE TRIGGER "set_user_firstJoinedAt_upd_trigger"
BEFORE UPDATE ON "user"
FOR EACH ROW
WHEN (OLD."joined" IS DISTINCT FROM NEW."joined")
EXECUTE FUNCTION "set_user_firstJoinedAt_trigger_func"();

--Used to sort the Userlist
ALTER TABLE "user" ADD COLUMN "nameSortable" text GENERATED ALWAYS AS (trim(remove_emojis(immutable_lower_unaccent("name")))) STORED;
ALTER TABLE "user" ADD COLUMN "firstNameSortable" text GENERATED ALWAYS AS (trim(remove_emojis(immutable_lower_unaccent("firstName")))) STORED;
ALTER TABLE "user" ADD COLUMN "lastNameSortable" text GENERATED ALWAYS AS (trim(remove_emojis(immutable_lower_unaccent("lastName")))) STORED;

ALTER TABLE "user" ADD COLUMN "isModerator" boolean GENERATED ALWAYS AS (CASE WHEN "role" = 'MODERATOR' THEN true ELSE false END) STORED;
ALTER TABLE "user" ADD COLUMN "currentlyInMeeting" boolean GENERATED ALWAYS AS (
    CASE WHEN
            "user"."joined" IS true
            AND "user"."expired" IS false
            AND "user"."loggedOut" IS false
            AND "user"."ejected" IS NOT true
        THEN true
        ELSE false
        END) STORED;

ALTER TABLE "user" ADD COLUMN "isSharingCamera" boolean GENERATED ALWAYS AS (
    CASE WHEN "user"."camerasCount" > 0
        THEN true
        ELSE false
        END) STORED;


CREATE OR REPLACE VIEW "v_user"
AS SELECT "user"."userId",
    "user"."extId",
    "user"."meetingId",
    "user"."name",
    "user"."nameSortable",
    "user"."firstName",
    "user"."firstNameSortable",
    "user"."lastName",
    "user"."lastNameSortable",
    "user"."avatar",
    "user"."color",
    "user"."away",
    "user"."awayTime",
    "user"."raiseHand",
    "user"."raiseHandTime",
    "user"."reactionEmoji",
    "user"."reactionEmojiTime",
    "user"."bot",
    "user"."guest",
    "user"."guestStatus",
    "user"."mobile",
    "user"."clientType",
    "user"."isDialIn",
    "user"."role",
    "user"."authed",
    "user"."joined",
    "user"."disconnected",
    "user"."expired",
    "user"."banned",
    "user"."loggedOut",
    "user"."registeredOn",
    "user"."registeredAt",
    "user"."presenter",
    "user"."pinned",
    "user"."requestedPresenter",
    "user"."requestedCameraByMod",
    "user"."pinnedTime",
    CASE WHEN "user"."role" = 'MODERATOR' THEN false ELSE "user"."locked" END "locked",
    "user"."speechLocale",
    "user"."captionLocale",
    CASE WHEN "user"."echoTestRunningAt" > current_timestamp - INTERVAL '3 seconds' THEN TRUE ELSE FALSE END "isRunningEchoTest",
    "user"."whiteboardWriteAccess",
    "user"."isModerator",
    "user"."currentlyInMeeting",
    "user"."lastFloorTime",
    "user"."isSharingCamera"
  FROM "user"
  WHERE "user"."currentlyInMeeting" is true;

CREATE INDEX "idx_v_user_meetingId_orderByColumns" ON "user"(
    "meetingId",
    "presenter" DESC NULLS FIRST,
    "role" ASC NULLS LAST,
    "isDialIn" DESC NULLS FIRST,
    "whiteboardWriteAccess" DESC NULLS FIRST,
    "nameSortable" ASC NULLS LAST,
    "registeredAt" ASC NULLS LAST,
    "userId" ASC NULLS LAST
)
WHERE "currentlyInMeeting" IS TRUE;

CREATE INDEX "idx_v_user_meetingId_raiseHand" ON "user"(
    "meetingId",
    "raiseHandTime" ASC NULLS LAST
)
WHERE "currentlyInMeeting" IS TRUE;

CREATE INDEX "idx_v_user_UsersBasicInfo" ON "user"(
    "meetingId",
    "nameSortable" ASC NULLS LAST,
    "userId" ASC NULLS LAST
)
WHERE "currentlyInMeeting" IS TRUE;

CREATE INDEX "idx_v_user_AudioOnlySubscription" ON "user"(
    "meetingId",
    "isSharingCamera",
    "isModerator",
    "lastFloorTime" DESC NULLS LAST,
    "userId" ASC NULLS LAST
)
WHERE "currentlyInMeeting" IS TRUE;


CREATE OR REPLACE VIEW "v_user_current" AS
SELECT
    "user"."userId",
    "user"."extId",
    "user"."authToken",
    "user"."meetingId",
    "user"."name",
    "user"."nameSortable",
    "user"."firstName",
    "user"."firstNameSortable",
    "user"."lastName",
    "user"."lastNameSortable",
    "user"."avatar",
    "user"."webcamBackground",
    "user"."color",
    "user"."away",
    "user"."raiseHand",
    "user"."reactionEmoji",
    "user"."guest",
    "user"."guestStatus",
    "user"."mobile",
    "user"."clientType",
    "user"."enforceLayout",
    "user"."logoutUrl",
    "user"."isDialIn",
    "user"."role",
    "user"."authed",
    "user"."joined",
    "user"."joinErrorCode",
    "user"."joinErrorMessage",
    "user"."disconnected",
    "user"."expired",
    "user"."ejected",
    "user"."ejectReason",
    "user"."ejectReasonCode",
    "user"."banned",
    "user"."loggedOut",
    "user"."registeredOn",
    "user"."registeredAt",
    "user"."presenter",
    "user"."pinned",
    "user"."pinnedTime",
    CASE WHEN "user"."role" = 'MODERATOR' THEN false ELSE "user"."locked" END "locked",
    "user"."speechLocale",
    "user"."captionLocale",
    "user"."whiteboardWriteAccess",
    "user"."echoTestRunningAt",
    CASE WHEN "user"."echoTestRunningAt" > current_timestamp - INTERVAL '3 seconds' THEN TRUE ELSE FALSE END "isRunningEchoTest",
    "user"."isModerator",
    "user"."currentlyInMeeting",
    "user"."lastFloorTime",
    "user"."isSharingCamera",
    "user"."inactivityWarningDisplay",
    "user"."inactivityWarningTimeoutSecs",
    "user"."requestedUnmuteByMod",
    "user"."requestedCameraByMod",
    "user"."requestedPresenter",
    "user"."bot"
FROM "user";

CREATE OR REPLACE VIEW "v_user_guest" AS
SELECT u."meetingId", u."userId",
u."guestStatus",
u."isWaiting",
rank() OVER (
    PARTITION BY u."meetingId"
    ORDER BY u."registeredOn" ASC, u."userId" ASC
) as "positionInWaitingQueue",
u."isAllowed",
u."isDenied",
COALESCE(NULLIF(u."guestLobbyMessage",''),NULLIF(mup."guestLobbyMessage",'')) AS "guestLobbyMessage"
FROM "user" u
JOIN "meeting_usersPolicies" mup using("meetingId")
where u."guestStatus" = 'WAIT'
and u."loggedOut" is false
and u."ejected" is not true;

create index "idx_v_user_guest" on "user"("meetingId", "userId", "isWaiting")
where "guestStatus" = 'WAIT'
and "loggedOut" is false
and "ejected" is not true;

--v_user_ref will be used only as foreign key (not possible to fetch this table directly through graphql)
--it is necessary because v_user has some conditions like "lockSettings-hideUserList"
--but viewers still needs to query this users as foreign key of chat, cameras, etc
CREATE OR REPLACE VIEW "v_user_ref"
AS SELECT
    "user"."meetingId",
    "user"."userId",
    "user"."extId",
    "user"."name",
    "user"."nameSortable",
    "user"."firstName",
    "user"."firstNameSortable",
    "user"."lastName",
    "user"."lastNameSortable",
    "user"."avatar",
    "user"."color",
    "user"."away",
    "user"."raiseHand",
    "user"."reactionEmoji",
    "user"."guest",
    "user"."guestStatus",
    "user"."mobile",
    "user"."clientType",
    "user"."isDialIn",
    "user"."role",
    "user"."authed",
    "user"."joined",
    "user"."disconnected",
    "user"."expired",
    "user"."banned",
    "user"."loggedOut",
    "user"."registeredOn",
    "user"."registeredAt",
    "user"."presenter",
    "user"."requestedPresenter",
    "user"."pinned",
    "user"."pinnedTime",
    CASE WHEN "user"."role" = 'MODERATOR' THEN false ELSE "user"."locked" END "locked",
    "user"."speechLocale",
    "user"."captionLocale",
    "user"."whiteboardWriteAccess",
    "user"."isModerator",
    "user"."currentlyInMeeting"
   FROM "user";

--Provide users that have joined in the meeting, either who is currently in meeting or has left
CREATE OR REPLACE VIEW "v_user_presenceLog"
AS SELECT
    "user"."meetingId",
    "user"."userId",
    "user"."extId",
    "user"."isModerator",
    "user"."currentlyInMeeting"
FROM "user"
where "firstJoinedAt" is not null;

CREATE UNLOGGED TABLE "user_sessionToken" (
	"meetingId" varchar(100),
	"userId" varchar(50),
	"sessionToken" varchar(16),
	"sessionName" varchar(255),
	"enforceLayout" varchar(50),
	"createdAt" timestamp with time zone not null default current_timestamp,
	"removedAt" timestamp with time zone,
	CONSTRAINT "user_sessionToken_pk" PRIMARY KEY ("meetingId", "userId","sessionToken"),
	FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);

CREATE INDEX "idx_user_sessionToken_pk_reverse" ON "user_sessionToken" ("sessionToken", "userId", "meetingId");

--Index for v_user_session
CREATE INDEX "idx_user_sessionToken_not_removed" ON "user_sessionToken" ("meetingId", "userId", "sessionToken") WHERE "removedAt" IS NULL;



create view "v_user_sessionToken" as select * from "user_sessionToken";
create view "v_user_session_current" as select * from "user_sessionToken";

CREATE UNLOGGED TABLE "user_graphqlConnection" (
	"graphqlConnectionId" serial PRIMARY KEY,
	"sessionToken" varchar(16),
	"clientSessionUUID" varchar(36),
	"clientType" varchar(50),
	"clientIsMobile" bool,
	"middlewareUID" varchar(36),
	"middlewareConnectionId" varchar(12),
	"establishedAt" timestamp with time zone,
	"closedAt" timestamp with time zone
);

CREATE INDEX "idx_user_graphqlConnection_sessionToken_closedAt" ON "user_graphqlConnection" ("sessionToken") where "closedAt" is null;


create view "v_user_session" as
select ust."meetingId", ust."userId", ust."sessionToken", ust."sessionName", ust."enforceLayout",
(   select count(1)
    from "user_graphqlConnection" ugc
    where ugc."sessionToken" = ust."sessionToken"
    and ugc."closedAt" is null) as "connectionsAlive"
from "user_sessionToken" ust
where ust."removedAt" is null
;

create unlogged table "user_metadata"(
    "meetingId" varchar(100),
    "userId" varchar(50),
    "sessionToken" varchar(16),
	"parameter" varchar(255),
	"value" varchar(1000),
	CONSTRAINT "user_metadata_pkey" PRIMARY KEY ("meetingId", "userId", "sessionToken", "parameter"),
	FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_user_metadata_pk_reverse" on "user_metadata" ("userId", "meetingId", "sessionToken", "parameter");

CREATE VIEW "v_user_metadata" AS
SELECT DISTINCT ON (ust."sessionToken", ust."meetingId", ust."userId", umd."parameter")
    ust."sessionToken",
    ust."meetingId",
    ust."userId",
    umd."parameter",
    umd."value"
FROM "user_sessionToken" ust
JOIN "user_metadata" umd
    ON umd."meetingId" = ust."meetingId"
    AND umd."userId" = ust."userId"
    AND (umd."sessionToken" = '' OR umd."sessionToken" = ust."sessionToken")
    --show params specific for a sessionToken first and generic (with empty sessionToken) last
ORDER BY ust."sessionToken", ust."meetingId", ust."userId", umd."parameter", umd."sessionToken" = '';

CREATE VIEW "v_user_welcomeMsgs" AS
SELECT
u."meetingId",
u."userId",
w."welcomeMsg",
CASE WHEN u."role" = 'MODERATOR' THEN w."welcomeMsgForModerators" ELSE NULL END "welcomeMsgForModerators"
FROM "user" u
join meeting_welcome w USING("meetingId");

create unlogged table "user_lockSettings" (
    "meetingId"             varchar(100),
    "userId"                varchar(50),
    "disablePublicChat"     boolean,
    CONSTRAINT "user_lockSettings_pkey" PRIMARY KEY ("meetingId", "userId"),
    FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_user_lockSettings_pk_reverse" on "user_lockSettings"("userId", "meetingId");

CREATE VIEW "v_user_lockSettings" as
SELECT
l."meetingId",
l."userId",
case when "user"."isModerator" then false else l."disablePublicChat" end "disablePublicChat"
FROM "user_lockSettings" l
join "user" on "user"."meetingId" = l."meetingId" and "user"."userId" = l."userId";

CREATE UNLOGGED TABLE "user_voice" (
    "meetingId" varchar(100),
	"userId" varchar(50),
	"voiceUserId" varchar(100),
	"callerName" text,
	"callerNum" text,
	"callingWith" varchar(100),
	"joined" boolean,
	"listenOnly" boolean,
	"listenOnlyInputDevice" boolean NOT NULL DEFAULT false,
	"muted" boolean,
	"deafened" boolean,
	"spoke" boolean,
	"talking" boolean,
	"floor" boolean,
	"lastFloorTime" varchar(25),
	"voiceConf" varchar(100),
	"endTime" bigint,
	"startTime" bigint,
	"voiceActivityAt" timestamp with time zone,
	CONSTRAINT "user_voice_pkey" PRIMARY KEY ("meetingId","userId"),
    FOREIGN KEY ("meetingId") REFERENCES "meeting"("meetingId") ON DELETE CASCADE
);
create index "idx_user_voice_pk_reverse" on "user_voice" ("userId", "meetingId");


--CREATE INDEX "idx_user_voice_userId" ON "user_voice"("userId");
-- + 6000 means it will hide after 6 seconds
--ALTER TABLE "user_voice" ADD COLUMN "hideTalkingIndicatorAt" timestamp with time zone
--GENERATED ALWAYS AS (to_timestamp((COALESCE("endTime","startTime") + 6000) / 1000)) STORED;

ALTER TABLE "user_voice" ADD COLUMN "startedAt" timestamp with time zone
GENERATED ALWAYS AS (to_timestamp("startTime"::double precision / 1000)) STORED;

ALTER TABLE "user_voice" ADD COLUMN "endedAt" timestamp with time zone
GENERATED ALWAYS AS (to_timestamp("endTime"::double precision / 1000)) STORED;

CREATE INDEX "idx_user_voice_userId_talking" ON "user_voice"("meetingId", "userId","talking");
--CREATE INDEX "idx_user_voice_userId_hideTalkingIndicatorAt" ON "user_voice"("meetingId", "userId","hideTalkingIndicatorAt");
CREATE INDEX "idx_user_voice_userId_voiceActivityAt" ON "user_voice"("meetingId", "voiceActivityAt") WHERE "voiceActivityAt" is not null;

CREATE OR REPLACE VIEW "v_user_voice" AS
SELECT "user_voice".*
FROM "user_voice"
WHERE "user_voice"."joined" is true;

-- This view is used ONLY for the `voice` relationship of v_user (user list, raised hands,
-- audio-only users, grid...). Its permission must never reference a per-user session variable
-- (X-Hasura-UserId, X-Hasura-LockedUserId...): that would make Hasura run the user list once per
-- connected user instead of once per meeting. The current user's own voice is served by
-- user_current.voice (v_user_voice). See bbb-graphql-server/scripts/check-userlist-cohort-safety.py
CREATE OR REPLACE VIEW "v_user_list_voice" AS
SELECT * FROM "v_user_voice";

--Populate voiceActivityAt to provide users that are active in audio via stream subscription using the view v_user_voice_activity
CREATE OR REPLACE FUNCTION "update_user_voice_voiceActivityAt_trigger_func"() RETURNS TRIGGER AS $$
BEGIN
    NEW."voiceActivityAt" := CASE WHEN
    								NEW."muted" IS false
    								or (OLD."muted" IS false and NEW."muted" is true)
    								or NEW."talking" is true
    								or (OLD."talking" IS true and NEW."talking" is false)
    								or (NEW."startTime" != OLD."startTime")
    								or (NEW."endTime" != OLD."endTime")
    								THEN current_timestamp
                                  ELSE OLD."voiceActivityAt"
                             END;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "update_user_voice_voiceActivityAt_trigger" BEFORE INSERT OR UPDATE ON "user_voice" FOR EACH ROW
EXECUTE FUNCTION "update_user_voice_voiceActivityAt_trigger_func"();

--Replicate user_voice.lastFloorTime into user.lastFloorTime
CREATE OR REPLACE FUNCTION "update_user_lastFloorTime_trigger_func"() RETURNS TRIGGER AS $$
BEGIN
    UPDATE "user"
    SET "lastFloorTime" = NEW."lastFloorTime"
    WHERE "meetingId" = NEW."meetingId" AND "userId" = NEW."userId";
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "insert_user_lastFloorTime_trigger" AFTER INSERT ON "user_voice"
    FOR EACH ROW EXECUTE FUNCTION "update_user_lastFloorTime_trigger_func"();

CREATE TRIGGER "update_user_lastFloorTime_trigger" AFTER UPDATE OF "lastFloorTime" ON "user_voice"
    FOR EACH ROW WHEN (NEW."lastFloorTime" IS DISTINCT FROM OLD."lastFloorTime")
    EXECUTE FUNCTION "update_user_lastFloorTime_trigger_func"();

CREATE OR REPLACE VIEW "v_user_voice_activity" AS
select
	"user_voice"."meetingId",
	"user_voice"."userId",
	"user_voice"."muted",
	"user_voice"."talking",
    "user_voice"."startTime",
    "user_voice"."endTime",
	"user_voice"."voiceActivityAt"
FROM "user_voice"
WHERE "voiceActivityAt" is not null
AND --filter recent activities to avoid receiving all history every time it starts the streming
    ("voiceActivityAt" > current_timestamp - '10 seconds'::interval
       OR "user_voice"."muted" is false
        OR "user_voice"."talking" is true
     )
;

----

CREATE UNLOGGED TABLE "user_camera" (
	"streamId" varchar(150) PRIMARY KEY,
	"meetingId" varchar(100),
    "userId" varchar(50),
    "contentType" varchar(50), --camera or screenshare
    "hasAudio" boolean,
    "showAsContent" boolean,
    FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
CREATE INDEX "idx_user_camera_userId" ON "user_camera"("meetingId", "userId");
CREATE INDEX "idx_user_camera_userId_reverse" ON "user_camera"("userId", "meetingId");
CREATE INDEX "idx_user_camera_meeting_contentType" ON "user_camera"("meetingId", "contentType", "showAsContent");

CREATE OR REPLACE VIEW "v_user_camera" AS
SELECT * FROM "user_camera";

-- this view will be used specifically for the join with user_current
CREATE OR REPLACE VIEW "v_user_current_camera" AS
SELECT * FROM "user_camera";

-- This view is used ONLY for the `cameras` relationship of v_user (user list, grid...).
-- Its permission must never reference a per-user session variable (see v_user_list_voice).
-- The current user's own cameras are served by user_current.cameras (v_user_current_camera)
-- and by the user_camera root field (v_user_camera).
CREATE OR REPLACE VIEW "v_user_list_camera" AS
SELECT * FROM "user_camera";

--Maintain user.camerasCount with the count of rows in user_camera for the same (meetingId, userId)
CREATE OR REPLACE FUNCTION "update_user_camerasCount_trigger_func"() RETURNS TRIGGER AS $$
DECLARE
    _meetingId varchar(100);
    _userId varchar(50);
BEGIN
    IF TG_OP = 'DELETE' THEN
        _meetingId := OLD."meetingId";
        _userId := OLD."userId";
    ELSE
        _meetingId := NEW."meetingId";
        _userId := NEW."userId";
    END IF;

    UPDATE "user"
    SET "camerasCount" = (
        SELECT count(*) FROM "user_camera"
        WHERE "meetingId" = _meetingId AND "userId" = _userId
    )
    WHERE "meetingId" = _meetingId AND "userId" = _userId;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "update_user_camerasCount_trigger"
AFTER INSERT OR DELETE ON "user_camera"
FOR EACH ROW EXECUTE FUNCTION "update_user_camerasCount_trigger_func"();

CREATE UNLOGGED TABLE "user_connectionStatus" (
	"meetingId" varchar(100),
    "userId" varchar(50),
    "sessionToken" varchar(16),
	"clientSessionUUID" varchar(36),
    "lastEntriesCap" integer,
    "connectionAliveAtMaxIntervalMs" numeric,
    "connectionAliveAt" timestamp with time zone,
    "serverRequestId" text,
    "networkRttInMs" numeric,
    "applicationRttInMs" numeric, --presenter only
    "traceLog" varchar(500), --presenter only
    "status" varchar(25),
    "statusUpdatedAt" timestamp with time zone,
    CONSTRAINT "user_connectionStatus_pkey" PRIMARY KEY ("meetingId","userId","sessionToken","clientSessionUUID"),
    FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_user_connectionStatus_pk_reverse" on "user_connectionStatus"("userId", "meetingId");

-- populate statusUpdatedAt
CREATE OR REPLACE FUNCTION "update_statusUpdatedAt"()
RETURNS TRIGGER AS $$
BEGIN
  NEW."statusUpdatedAt" := NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trigger_update_statusUpdatedAt"
BEFORE INSERT OR UPDATE ON "user_connectionStatus"
FOR EACH ROW
EXECUTE FUNCTION "update_statusUpdatedAt"();


create view "v_user_connectionStatus" as select * from "user_connectionStatus";




--Populate connectionAliveAtMaxIntervalMs to calc clientNotResponding
--It will sum settings public.stats.interval + public.stats.rtt.critical
CREATE OR REPLACE FUNCTION "update_connectionAliveAtMaxIntervalMs"()
RETURNS TRIGGER AS $$
BEGIN
    SELECT ("clientSettingsJson"->'public'->'stats'->'rtt'->'critical')::int
            +
           ("clientSettingsJson"->'public'->'stats'->'interval')::int,
         ("clientSettingsJson"->'public'->'stats'->'lastEntriesCap')::int
         INTO NEW."connectionAliveAtMaxIntervalMs", NEW."lastEntriesCap"
    from "meeting_clientSettings" mcs
    where mcs."meetingId" = NEW."meetingId";
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trigger_update_connectionAliveAtMaxIntervalMs"
BEFORE INSERT ON "user_connectionStatus"
FOR EACH ROW
EXECUTE FUNCTION "update_connectionAliveAtMaxIntervalMs"();

CREATE UNLOGGED TABLE "user_connectionStatusHistory" (
    "meetingId" varchar(100),
	"userId" varchar(50),
	"sessionToken" varchar(16),
	"clientSessionUUID" varchar(36),
	"networkRttInMs" numeric,
	"status" varchar(25),
	"statusUpdatedAt" timestamp with time zone,
	FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_user_connectionStatusHistory" on "user_connectionStatusHistory"("meetingId", "userId", "statusUpdatedAt");
create index "idx_user_connectionStatusHistory_reverse" on "user_connectionStatusHistory"("userId", "meetingId", "statusUpdatedAt");
create index "idx_userSession_connectionStatusHistory" on "user_connectionStatusHistory"("meetingId", "userId","sessionToken","clientSessionUUID", "statusUpdatedAt");
create index "idx_userSession_connectionStatusHistory_reverse" on "user_connectionStatusHistory"("userId", "meetingId","sessionToken","clientSessionUUID", "statusUpdatedAt");

create view "v_user_connectionStatusHistory" as select * from "user_connectionStatusHistory";

CREATE UNLOGGED TABLE "user_connectionStatusMetrics" (
	"meetingId" varchar(100),
    "userId" varchar(50),
    "sessionToken" varchar(16),
	"status" varchar(25),
	"occurrencesCount" integer,
	"firstOccurrenceAt" timestamp with time zone,
	"lastOccurrenceAt" timestamp with time zone,
	"lowestNetworkRttInMs" numeric,
    "highestNetworkRttInMs" numeric,
    "lastNetworkRttInMs" numeric,
	CONSTRAINT "user_connectionStatusMetrics_pkey" PRIMARY KEY ("meetingId","userId","sessionToken","status"),
	FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_user_connectionStatusMetrics_pk_reverse" on "user_connectionStatusMetrics"("userId", "meetingId");

--This function populate rtt, status and the table user_connectionStatusMetrics
CREATE OR REPLACE FUNCTION "update_user_connectionStatus_trigger_func"() RETURNS TRIGGER AS $$
BEGIN
	IF NEW."connectionAliveAt" IS NULL THEN
		RETURN NEW;
	END IF;

    --Update table user_connectionStatusMetrics
    WITH upsert AS (UPDATE "user_connectionStatusMetrics" SET
    "occurrencesCount" = "user_connectionStatusMetrics"."occurrencesCount" + 1,
    "highestNetworkRttInMs" = GREATEST("user_connectionStatusMetrics"."highestNetworkRttInMs",NEW."networkRttInMs"),
    "lowestNetworkRttInMs" = LEAST("user_connectionStatusMetrics"."lowestNetworkRttInMs",NEW."networkRttInMs"),
    "lastNetworkRttInMs" = NEW."networkRttInMs",
    "lastOccurrenceAt" = current_timestamp
    WHERE "meetingId"=NEW."meetingId"
    AND "userId"=NEW."userId"
    AND "sessionToken"=NEW."sessionToken"
    AND "status"= NEW."status" RETURNING *)
    INSERT INTO "user_connectionStatusMetrics"("meetingId","userId","sessionToken","status","occurrencesCount", "firstOccurrenceAt", "lastOccurrenceAt",
    "highestNetworkRttInMs", "lowestNetworkRttInMs", "lastNetworkRttInMs")
    SELECT NEW."meetingId", NEW."userId", NEW."sessionToken", NEW."status", 1, current_timestamp, current_timestamp,
    NEW."networkRttInMs", NEW."networkRttInMs", NEW."networkRttInMs"
    WHERE NOT EXISTS (SELECT * FROM upsert);

    --Store history into user_connectionStatusHistory
    INSERT INTO "user_connectionStatusHistory"("meetingId","userId","sessionToken","networkRttInMs","status","statusUpdatedAt")
    SELECT NEW."meetingId", NEW."userId", NEW."sessionToken", NEW."networkRttInMs", NEW."status", NEW."statusUpdatedAt";

    --Keep only the `lastEntriesCap`
    DELETE FROM "user_connectionStatusHistory"
    WHERE ("meetingId", "userId", "sessionToken", "statusUpdatedAt") IN (
        SELECT "meetingId", "userId", "sessionToken", "statusUpdatedAt"
        FROM "user_connectionStatusHistory"
        WHERE "meetingId" = NEW."meetingId"
        AND "userId" = NEW."userId"
        AND "sessionToken" = NEW."sessionToken"
        ORDER BY "statusUpdatedAt" DESC
        OFFSET NEW."lastEntriesCap"
    );

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "update_user_connectionStatus_trigger" AFTER UPDATE OF "connectionAliveAt" ON "user_connectionStatus"
    FOR EACH ROW EXECUTE FUNCTION "update_user_connectionStatus_trigger_func"();

CREATE OR REPLACE VIEW "v_user_connectionStatusReport" AS
SELECT distinct on (u."meetingId", u."userId")
u."meetingId",
u."userId",
cs."sessionToken",
cs."connectionAliveAt",
cs."status" AS "currentStatus",
CASE WHEN
    u."currentlyInMeeting"
    AND cs."connectionAliveAt" < current_timestamp - INTERVAL '1 millisecond' * cs."connectionAliveAtMaxIntervalMs"
    THEN TRUE
    ELSE FALSE
END AS "clientNotResponding",
csm."status" as "lastUnstableStatus",
csm."lastOccurrenceAt" AS "lastUnstableStatusAt"
FROM "user" u
JOIN "user_connectionStatus" cs ON cs."meetingId" = u."meetingId" and cs."userId" = u."userId"
LEFT JOIN "user_connectionStatusMetrics" csm ON csm."meetingId" = u."meetingId" AND csm."userId" = u."userId" AND csm."status" != 'normal'
order by u."meetingId", u."userId", cs."sessionToken", csm."lastOccurrenceAt" desc;

CREATE INDEX "idx_user_connectionStatusMetrics_UnstableReport" ON "user_connectionStatusMetrics" ("meetingId", "userId") WHERE "status" != 'normal';
CREATE INDEX "idx_user_name_trgm" ON "user" USING gin ("name" gin_trgm_ops) WHERE "currentlyInMeeting" IS TRUE;

--ALTER TABLE "user_connectionStatus" ADD COLUMN "applicationRttInMs" NUMERIC GENERATED ALWAYS AS
--(CASE WHEN  "connectionAliveAt" IS NULL OR "userClientResponseAt" IS NULL THEN NULL
--ELSE EXTRACT(EPOCH FROM ("userClientResponseAt" - "connectionAliveAt")) * 1000
--END) STORED;
--
--ALTER TABLE "user_connectionStatus" ADD COLUMN "last" NUMERIC GENERATED ALWAYS AS
--(CASE WHEN  "connectionAliveAt" IS NULL OR "userClientResponseAt" IS NULL THEN NULL
--ELSE EXTRACT(EPOCH FROM ("userClientResponseAt" - "connectionAliveAt")) * 1000
--END) STORED;


--CREATE OR REPLACE VIEW "v_user_connectionStatus" AS
--SELECT u."meetingId", u."userId", uc.status, uc."statusUpdatedAt", uc."connectionAliveAt",
--CASE WHEN "statusUpdatedAt" < current_timestamp - INTERVAL '20 seconds' THEN TRUE ELSE FALSE END AS "clientNotResponding"
--FROM "user" u
--LEFT JOIN "user_connectionStatus" uc ON uc."userId" = u."userId";

CREATE UNLOGGED TABLE "user_clientSettings"(
	"meetingId" varchar(100),
    "userId" varchar(50),
	"userClientSettingsJson" jsonb,
	CONSTRAINT "user_clientSettings_pkey" PRIMARY KEY ("meetingId","userId"),
    FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
CREATE INDEX "idx_user_clientSettings_pk_reverse" ON "user_clientSettings"("userId", "meetingId");

create view "v_user_clientSettings" as select * from "user_clientSettings";


CREATE UNLOGGED TABLE "user_reaction" (
	"meetingId" varchar(100),
    "userId" varchar(50),
	"reactionEmoji" varchar(25),
	"durationInSeconds" integer not null,
	"createdAt" timestamp with time zone not null,
	"expiresAt" timestamp with time zone,
	FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_user_reaction_user_meeting" on "user_reaction" ("userId", "meetingId");

--Set expiresAt on insert or update user_reaction
--Set user.reactionEmoji with the latest emoji inserted
CREATE OR REPLACE FUNCTION "update_user_reaction_trigger_func"() RETURNS TRIGGER AS $$
BEGIN
    UPDATE "user"
    SET "reactionEmoji" = nullif(lower(NEW."reactionEmoji"),'none'),
        "reactionEmojiTime" = case when NULLIF(LOWER(NEW."reactionEmoji"),'none') is null then null else current_timestamp end
    WHERE "userId" = NEW."userId" AND "meetingId" = NEW."meetingId";

    NEW."expiresAt" := NEW."createdAt" + '1 seconds'::INTERVAL * NEW."durationInSeconds";
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "update_user_reaction_trigger" BEFORE UPDATE ON "user_reaction"
    FOR EACH ROW EXECUTE FUNCTION "update_user_reaction_trigger_func"();

CREATE TRIGGER "insert_user_reaction_trigger" BEFORE INSERT ON "user_reaction" FOR EACH ROW
EXECUTE FUNCTION "update_user_reaction_trigger_func"();

--ALTER TABLE "user_reaction" ADD COLUMN "expiresAt" timestamp with time zone GENERATED ALWAYS AS ("createdAt" + '1 seconds'::INTERVAL * "durationInSeconds") STORED;

CREATE INDEX "idx_user_reaction_userId_createdAt" ON "user_reaction"("meetingId", "userId", "expiresAt");

CREATE VIEW v_user_reaction AS
SELECT ur."meetingId", ur."userId", ur."reactionEmoji", ur."createdAt", ur."expiresAt"
FROM "user_reaction" ur
WHERE "expiresAt" >= current_timestamp;

CREATE UNLOGGED TABLE "user_transcriptionError"(
	"meetingId" varchar(100),
    "userId" varchar(50),
	"errorCode" varchar(255),
	"errorMessage" text,
	"lastUpdatedAt" timestamp with time zone DEFAULT now(),
	CONSTRAINT "user_transcriptionError_pkey" PRIMARY KEY ("meetingId","userId"),
    FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
CREATE INDEX "idx_user_transcriptionError_pk_reverse" ON "user_transcriptionError"("userId", "meetingId");

create view "v_user_transcriptionError" as select * from "user_transcriptionError";


create view "v_meeting" as
select "meeting".*,  "user_ended"."name" as "endedByUserName"
from "meeting"
left join "user" "user_ended" on "user_ended"."meetingId" = "meeting"."meetingId" and "user_ended"."userId" = "meeting"."endedBy"
;

create view "v_meeting_learningDashboard" as
select "meetingId", "learningDashboardAccessToken"
from "v_meeting";


CREATE OR REPLACE VIEW "v_user_whiteboardWriteAccess" AS
select "meetingId", "userId", "name", "presenter", "isModerator"
FROM "user"
WHERE "user"."currentlyInMeeting" is true
AND (
        "user"."whiteboardWriteAccess" is true
        OR "user"."presenter" is true
    );

CREATE OR REPLACE VIEW "v_user_whiteboardCursorAccess" AS
select "meetingId", "userId", "name", "presenter", "isModerator"
FROM "user"
WHERE "user"."currentlyInMeeting" is true
AND (
        "user"."whiteboardWriteAccess" is true
        OR "user"."presenter" is true
    );

CREATE INDEX "idx_user_whiteboardWriteAccess" ON "user"("meetingId", "userId") INCLUDE ("meetingId", "userId", "name", "presenter", "isModerator")
WHERE "user"."currentlyInMeeting" is true
AND (
        "user"."whiteboardWriteAccess" is true
        OR "user"."presenter" is true
    );


create unlogged table "user_activity"(
	"meetingId" varchar(100),
    "userId" varchar(50),
    "bucketTime" timestamp with time zone,
    "activityName" text,
	"count" integer,
	CONSTRAINT "user_activity_pkey" PRIMARY KEY ("meetingId", "userId", "bucketTime", "activityName"),
	FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE cascade
);
create index "idx_user_activity_orderBy" on "user_activity" ("meetingId", "userId", "bucketTime" asc nulls last, "activityName" asc nulls last);

-- ===================== CHAT TABLES


CREATE UNLOGGED TABLE "chat" (
    "meetingId" varchar(100) REFERENCES "meeting"("meetingId") ON DELETE CASCADE,
    "chatId"  varchar(100),
    "access" varchar(20),
    "createdBy" varchar(25),
    "totalMessages" integer,
    "pinnedMessageId" varchar(100),
    "pinnedByUserId" varchar(100),
    "pinnedAt" timestamp with time zone,
    CONSTRAINT "chat_pkey" PRIMARY KEY ("meetingId", "chatId")
);
CREATE INDEX "idx_chat_pk_reverse" ON "chat"("chatId","meetingId");

CREATE UNLOGGED TABLE "chat_user" (
	"chatId" varchar(100),
	"meetingId" varchar(100),
	"userId" varchar(50),
	"lastSeenAt" timestamp with time zone,
	"startedTypingAt" timestamp with time zone,
	"lastTypingAt" timestamp with time zone,
	"visible" boolean,
	"totalUnreadMessages" integer,
	CONSTRAINT "chat_user_pkey" PRIMARY KEY ("meetingId","chatId","userId"),
    CONSTRAINT chat_fk FOREIGN KEY ("chatId", "meetingId") REFERENCES "chat"("chatId", "meetingId") ON DELETE CASCADE
);

CREATE INDEX "idx_chat_user_pk_reverse" ON "chat_user"("userId", "meetingId", "chatId");
CREATE INDEX "idx_chat_user_pk_reverse_b" ON "chat_user"("chatId", "meetingId", "userId");
CREATE INDEX "idx_chat_user_chatId_visible" ON "chat_user"("chatId", "meetingId", "userId") WHERE "visible" is true;
CREATE INDEX "idx_chat_user_meetingId_visible" ON "chat_user"("meetingId", "userId", "chatId") WHERE "visible" is true;


--TRIGER startedTypingAt
CREATE OR REPLACE FUNCTION "update_chat_user_startedTypingAt_trigger_func"() RETURNS TRIGGER AS $$
BEGIN
    NEW."startedTypingAt" := CASE WHEN NEW."lastTypingAt" IS NULL THEN NULL
                                  WHEN OLD."lastTypingAt" IS NULL THEN NEW."lastTypingAt"
                                  WHEN OLD."lastTypingAt" < NEW."lastTypingAt" - INTERVAL '5 seconds' THEN NEW."lastTypingAt"
                                  ELSE OLD."startedTypingAt"
                             END;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "update_chat_user_startedTypingAt_trigger" BEFORE UPDATE OF "lastTypingAt" ON "chat_user"
    FOR EACH ROW EXECUTE FUNCTION "update_chat_user_startedTypingAt_trigger_func"();


create view "v_chat_user" as select * from "chat_user";

CREATE INDEX "idx_v_user_typing_public" ON chat_user("meetingId", "startedTypingAt")
WHERE "chatId" = 'MAIN-PUBLIC-GROUP-CHAT'
AND "lastTypingAt" IS NOT NULL;

CREATE INDEX "idx_v_user_typing_private" ON chat_user("meetingId", "userId", "chatId")
WHERE "chatId" != 'MAIN-PUBLIC-GROUP-CHAT'
AND "visible" is true;

CREATE OR REPLACE VIEW "v_user_typing_public" AS
SELECT "meetingId", "chatId", "userId", "lastTypingAt", "startedTypingAt"
FROM chat_user
WHERE "chatId" = 'MAIN-PUBLIC-GROUP-CHAT'
AND "lastTypingAt" > current_timestamp - INTERVAL '5 seconds';

CREATE OR REPLACE VIEW "v_user_typing_private" AS
SELECT chat_user."meetingId", chat_user."chatId", chat_user."userId" as "queryUserId", chat_with."userId", chat_with."lastTypingAt", chat_with."startedTypingAt"
FROM chat_user
JOIN "chat_user" chat_with ON chat_with."meetingId" = chat_user."meetingId"
							AND chat_with."chatId" = chat_user."chatId"
							AND chat_with."userId" != chat_user."userId"
							AND chat_with."lastTypingAt" > current_timestamp - INTERVAL '5 seconds'
WHERE chat_user."chatId" != 'MAIN-PUBLIC-GROUP-CHAT'
AND chat_user."visible" is true;

CREATE UNLOGGED TABLE "chat_message" (
	"messageId" varchar(100) PRIMARY KEY,
	"chatId" varchar(100),
	"meetingId" varchar(100),
	"correlationId" varchar(100), --create by akka-apps
	"messageSequence" integer, --populated via trigger
	"chatEmphasizedText" boolean,
	"message" text,
	"messageAsHtml" text,
	"messageType" varchar(50),
	"replyToMessageId" varchar(100) references "chat_message"("messageId"),
	"messageMetadata" text,
    "senderId" varchar(100),
    "senderName" text,
	"senderRole" varchar(20),
	"createdAt" timestamp with time zone not null,
	"editedAt" timestamp with time zone,
	"deletedByUserId" varchar(100),
	"deletedAt" timestamp with time zone,
    CONSTRAINT chat_fk FOREIGN KEY ("chatId", "meetingId") REFERENCES "chat"("chatId", "meetingId") ON DELETE CASCADE
);
CREATE INDEX "idx_chat_message_chatId" ON "chat_message"("chatId","meetingId");

--Trigger to populate the message with its sequence number (useful to identify the page it lies)
CREATE OR REPLACE FUNCTION "update_chatMessage_messageSequence"()
RETURNS TRIGGER AS $$
BEGIN
    SELECT count(1)+1 INTO NEW."messageSequence"
    from "chat_message" cm
    where cm."meetingId" = NEW."meetingId"
    and cm."chatId" = NEW."chatId"
    and cm."createdAt" <= NEW."createdAt";
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trigger_update_chatMessage_messageSequence"
BEFORE INSERT ON "chat_message"
FOR EACH ROW
EXECUTE FUNCTION "update_chatMessage_messageSequence"();


CREATE OR REPLACE FUNCTION "update_chat_totalMessages"()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        UPDATE "chat"
        SET "totalMessages" = COALESCE("totalMessages", 0) + 1
        WHERE "meetingId" = NEW."meetingId"
        AND "chatId" = NEW."chatId";
       ELSIF TG_OP = 'DELETE' THEN
        UPDATE "chat"
        SET "totalMessages" = GREATEST(COALESCE("totalMessages", 0) - 1, 0)
        WHERE "meetingId" = OLD."meetingId"
        AND "chatId" = OLD."chatId";
       END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trigger_update_chat_totalMessages"
AFTER INSERT OR DELETE ON "chat_message" FOR EACH ROW
EXECUTE FUNCTION "update_chat_totalMessages"();

-- Start of Triggers related with totalUnreadMessages

CREATE OR REPLACE FUNCTION "update_chat_user_totalUnreadMessages"(_meetingId text, _chatId text, _userId text DEFAULT NULL)
RETURNS void AS $$
BEGIN
  UPDATE "chat_user" cu
  SET "totalUnreadMessages" = (
    SELECT COUNT(1)
    FROM chat_message cm
    JOIN "user" u
      ON u."meetingId" = cu."meetingId"
     AND u."userId"    = cu."userId"
    WHERE cm."meetingId" = cu."meetingId"
      AND cm."chatId"    = cu."chatId"
      AND cm."senderId" IS DISTINCT FROM cu."userId"
      AND cm."createdAt" > COALESCE(cu."lastSeenAt", u."registeredAt")
  )
  WHERE cu."meetingId" = _meetingId
    AND cu."chatId"    = _chatId
    AND (_userId IS NULL OR cu."userId" = _userId)
    AND cu."totalUnreadMessages" IS DISTINCT FROM (
      SELECT COUNT(1)
      FROM chat_message cm
      JOIN "user" u
        ON u."meetingId" = cu."meetingId"
       AND u."userId"    = cu."userId"
      WHERE cm."meetingId" = cu."meetingId"
        AND cm."chatId"    = cu."chatId"
        AND cm."senderId" IS DISTINCT FROM cu."userId"
        AND cm."createdAt" > COALESCE(cu."lastSeenAt", u."registeredAt")
    );
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "trg_chat_message_update_unread"()
RETURNS TRIGGER AS $$
DECLARE
  _meetingId text;
  _chatId    text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    _meetingId := OLD."meetingId";
    _chatId    := OLD."chatId";
  ELSE
    _meetingId := NEW."meetingId";
    _chatId    := NEW."chatId";
  END IF;

  PERFORM "update_chat_user_totalUnreadMessages"(_meetingId, _chatId, NULL);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_chat_message_update_unread"
AFTER DELETE ON "chat_message"
FOR EACH ROW EXECUTE FUNCTION "trg_chat_message_update_unread"();

CREATE OR REPLACE FUNCTION "trg_chat_user_update_unread"()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."lastSeenAt" IS DISTINCT FROM OLD."lastSeenAt" THEN
    PERFORM "update_chat_user_totalUnreadMessages"(NEW."meetingId", NEW."chatId", NEW."userId");
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_chat_user_update_unread
AFTER UPDATE OF "lastSeenAt" ON "chat_user"
FOR EACH ROW EXECUTE FUNCTION "trg_chat_user_update_unread"();



CREATE OR REPLACE FUNCTION "update_chat_user_totalUnreadMessagesInsert"() RETURNS TRIGGER AS $$
BEGIN
  UPDATE "chat_user" cu
  SET "totalUnreadMessages" = coalesce("totalUnreadMessages",0) + 1
  WHERE cu."meetingId" = NEW."meetingId"
    AND cu."chatId"    = NEW."chatId"
    AND cu."userId" IS DISTINCT FROM NEW."senderId";
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_chat_message_update_unreadInsert"
AFTER INSERT ON "chat_message"
FOR EACH ROW EXECUTE FUNCTION "update_chat_user_totalUnreadMessagesInsert"();


-- End of Triggers related with totalUnreadMessages


CREATE OR REPLACE FUNCTION "update_chatUser_clear_lastTypingAt_trigger_func"() RETURNS TRIGGER AS $$
BEGIN
  UPDATE "chat_user"
  SET "lastTypingAt" = null
  WHERE "chatId" = NEW."chatId" AND "meetingId" = NEW."meetingId" AND "userId" = NEW."senderId";
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "update_chatUser_clear_lastTypingAt_trigger" AFTER INSERT OR UPDATE ON chat_message FOR EACH ROW
EXECUTE FUNCTION "update_chatUser_clear_lastTypingAt_trigger_func"();


CREATE UNLOGGED TABLE "chat_message_history" (
	"messageId" varchar(100) REFERENCES "chat_message"("messageId") ON DELETE CASCADE,
	"meetingId" varchar(100),
	"messageVersionSequence" integer, --populated via trigger
	"message" text,
	"messageAsHtml" text,
	"senderId" varchar(100),
	"createdAt" timestamp with time zone,
	"movedToHistoryAt" timestamp with time zone default current_timestamp,
    CONSTRAINT chat_message_history_pk PRIMARY KEY ("messageId", "messageVersionSequence")
);

CREATE OR REPLACE VIEW "v_chat_message_history" AS SELECT * FROM "chat_message_history";

CREATE OR REPLACE FUNCTION "update_chat_message_history_trigger_func"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."message" IS DISTINCT FROM OLD."message" THEN
        insert into "chat_message_history"("messageId", "meetingId", "messageVersionSequence", "message", "messageAsHtml", "senderId", "createdAt")
	    values (OLD."messageId",
	            OLD."meetingId",
	            (select count(1) from "chat_message_history" prev where prev."messageId" = OLD."messageId"),
	            OLD."message",
	            OLD."messageAsHtml",
	            OLD."senderId",
	            coalesce(OLD."editedAt",OLD."createdAt")
	            );
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "update_chat_message_history_trigger" BEFORE UPDATE OF "message" ON "chat_message"
    FOR EACH ROW EXECUTE FUNCTION "update_chat_message_history_trigger_func"();


CREATE OR REPLACE VIEW "v_chat" AS
SELECT 	"user"."meetingId",
        "user"."userId",
        case when "user"."userId" = "chat"."createdBy" then true else false end "amIOwner",
		"chat"."chatId",
		cu."visible",
		chat_with."userId" AS "participantId",
		"chat"."totalMessages",
		cu."totalUnreadMessages" AS "totalUnread",
		cu."lastSeenAt",
		CASE WHEN "chat"."access" = 'PUBLIC_ACCESS' THEN true ELSE false end "public",
        "chat"."pinnedMessageId",
        "chat"."pinnedByUserId",
        "chat"."pinnedAt",
        last_msg."lastMessage",
        last_msg."lastMessageAt",
        deleted_by."name" AS "lastMessageDeletedByName",
        last_msg."lastMessageMetadata"
FROM "user"
JOIN "chat_user" cu ON cu."meetingId" = "user"."meetingId" AND cu."userId" = "user"."userId"
--now it will always add chat_user for public chat onUserJoin
--JOIN "chat" ON "user"."meetingId" = chat."meetingId" AND (cu."chatId" = chat."chatId" OR chat."chatId" = 'MAIN-PUBLIC-GROUP-CHAT')
JOIN "chat" ON "user"."meetingId" = chat."meetingId" AND cu."chatId" = chat."chatId"
LEFT JOIN "chat_user" chat_with ON chat_with."meetingId" = chat."meetingId" AND
                                    chat_with."chatId" = chat."chatId" AND
                                    chat_with."userId" != cu."userId"  AND
                                    chat_with."chatId" != 'MAIN-PUBLIC-GROUP-CHAT'
--last message preview for the chats list (issue 25416): resolved here so the private
--chat list renders the preview from the chats subscription itself, instead of gating it
--behind a per-item subscription that mounts the row a moment later and shifts the list.
--Index Scan Backward on idx_v_chat_message_unread ("meetingId","chatId","createdAt") -> rows=1.
LEFT JOIN LATERAL (
    SELECT cm."message"         AS "lastMessage",
           cm."createdAt"       AS "lastMessageAt",
           cm."deletedByUserId" AS "lastMessageDeletedByUserId",
           cm."messageMetadata" AS "lastMessageMetadata"
    FROM "chat_message" cm
    WHERE cm."meetingId" = "user"."meetingId"
      AND cm."chatId"    = cu."chatId"
    ORDER BY cm."createdAt" DESC
    LIMIT 1
) last_msg ON true
--resolve the deleter's display name so a soft-deleted last message (message=NULL,
--deletedByUserId set) can reuse the existing "deleted by {userName}" preview label.
LEFT JOIN "user" deleted_by ON deleted_by."meetingId" = "user"."meetingId"
                           AND deleted_by."userId"    = last_msg."lastMessageDeletedByUserId"
WHERE cu."visible" is true;

CREATE INDEX "idx_v_chat_with" on chat_user("meetingId","chatId","userId") WHERE "chatId" != 'MAIN-PUBLIC-GROUP-CHAT';
CREATE INDEX "idx_v_chat_message_unread" ON "chat_message"("meetingId","chatId","createdAt" asc);

CREATE OR REPLACE VIEW "v_chat_message_public" AS
SELECT cm.*
FROM chat_message cm
WHERE cm."chatId" = 'MAIN-PUBLIC-GROUP-CHAT';

CREATE OR REPLACE VIEW "v_chat_message_private" AS
SELECT  cu."meetingId",
        cu."userId",
        cm."messageId",
        cm."chatId",
        cm."correlationId",
        cm."messageSequence",
        cm."chatEmphasizedText",
        cm."message",
        cm."messageAsHtml",
        cm."messageType",
        cm."replyToMessageId",
        cm."messageMetadata",
        cm."senderId",
        cm."senderName",
        cm."senderRole",
        cm."createdAt",
        cm."editedAt",
        cm."deletedByUserId",
        cm."deletedAt",
        CASE WHEN chat_with."lastSeenAt" >= cm."createdAt" THEN true ELSE false end "recipientHasSeen"
FROM chat_message cm
JOIN chat_user cu ON cu."meetingId" = cm."meetingId" AND cu."chatId" = cm."chatId"
LEFT JOIN "chat_user" chat_with ON chat_with."meetingId" = cm."meetingId"
                                AND chat_with."chatId" = cm."chatId"
                                AND chat_with."userId" != cu."userId"
WHERE cm."chatId" != 'MAIN-PUBLIC-GROUP-CHAT';

CREATE INDEX "idx_v_chat_message_private" ON chat_message ("meetingId", "chatId", "createdAt")
WHERE "chatId" != 'MAIN-PUBLIC-GROUP-CHAT';

CREATE UNLOGGED TABLE "chat_message_reaction" (
	"meetingId" varchar(100),
	"messageId" varchar(100) REFERENCES "chat_message"("messageId") ON DELETE CASCADE,
	"userId" varchar(100) not null,
	"reactionEmoji" varchar(25),
	"createdAt" timestamp with time zone,
    CONSTRAINT chat_message_reaction_pk PRIMARY KEY ("messageId", "userId", "reactionEmoji"),
    FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
CREATE INDEX "chat_message_reaction_meeting_message_idx" ON "chat_message_reaction"("meetingId","messageId","createdAt" asc nulls last);
CREATE INDEX "chat_message_reaction_meeting_message_idx_rev" ON "chat_message_reaction"("messageId", "meetingId","createdAt" asc nulls last);

CREATE OR REPLACE VIEW "v_chat_message_reaction" AS SELECT * FROM "chat_message_reaction";


--============ Presentation / Annotation


CREATE UNLOGGED TABLE "pres_presentation" (
	"presentationId" varchar(100) PRIMARY KEY,
	"meetingId" varchar(100) REFERENCES "meeting"("meetingId") ON DELETE CASCADE,
	"uploadUserId" varchar(100),
    "uploadTemporaryId" varchar(500), --generated by UI
    "uploadToken" varchar(100), --generated by Akka-apps, used for upload POST
	"name" varchar(500),
	"filenameConverted" varchar(500),
	"isDefault" boolean,
	"current" boolean,
	"preloadNextPages" integer,
	"removable" boolean,
	"downloadable" boolean,
	"downloadFileExtension" varchar(25),
	"downloadFileUri" varchar(500),
    "uploadCompletionNotified" boolean,
    "uploadInProgress" boolean,
    "uploadCompleted" boolean,
    "uploadErrorMsgKey" varchar(100),
    "uploadErrorDetailsJson" jsonb,
    "totalPages" integer,
    "exportToChatStatus" varchar(25),
    "exportToChatCurrentPage" integer,
    "exportToChatHasError" boolean,
    "createdAt" timestamp with time zone DEFAULT now()
);
CREATE INDEX "idx_pres_presentation_meetingId_uploadUserId" ON "pres_presentation"("meetingId","uploadUserId");
CREATE INDEX "idx_pres_presentation_meetingId_curr" ON "pres_presentation"("meetingId") where "current" is true;

--Populate preloadNextPages, which will be used to provide the SVG of next slides at pres_page_curr
CREATE OR REPLACE FUNCTION "update_preloadNextPages"() RETURNS TRIGGER AS $$
BEGIN
    SELECT coalesce(("clientSettingsJson"->'public'->'app'->'preloadNextSlides')::int, 0)
    INTO NEW."preloadNextPages"
    FROM "meeting_clientSettings" mcs
    WHERE mcs."meetingId" = NEW."meetingId";
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trigger_update_preloadNextPages" BEFORE INSERT ON "pres_presentation"
FOR EACH ROW EXECUTE FUNCTION "update_preloadNextPages"();


CREATE UNLOGGED TABLE "pres_page" (
	"pageId" varchar(100) PRIMARY KEY,
	"presentationId" varchar(100) REFERENCES "pres_presentation"("presentationId") ON DELETE CASCADE,
	"num" integer,
	"urlsJson" jsonb,
	"content" TEXT,
	"speakerNotes" TEXT,
	"speakerNotesJson" jsonb,
	"slideTitle" TEXT,
	"slideRevealed" boolean default false,
	"current" boolean,
	"xOffset" NUMERIC,
	"yOffset" NUMERIC,
	"widthRatio" NUMERIC,
	"heightRatio" NUMERIC,
    "width" NUMERIC,
    "height" NUMERIC,
    "viewBoxWidth" NUMERIC,
    "viewBoxHeight" NUMERIC,
    "maxImageWidth" integer,
    "maxImageHeight" integer,
    "uploadCompleted" boolean,
    "infiniteWhiteboard" boolean,
    "fitToWidth" boolean,
    -- A position holds one page. Deferrable: an insert moves the pages after it in one UPDATE.
    UNIQUE("presentationId","num") DEFERRABLE
);
CREATE INDEX "idx_pres_page_presentationId" ON "pres_page"("presentationId");
CREATE INDEX "idx_pres_page_presentationId_curr" ON "pres_page"("presentationId") where "current" is true;

CREATE OR REPLACE VIEW public.v_pres_presentation AS
SELECT pres_presentation."meetingId",
	pres_presentation."presentationId",
	pres_presentation."name",
	pres_presentation."filenameConverted",
	pres_presentation."isDefault",
	pres_presentation."current",
	pres_presentation."downloadable",
	pres_presentation."downloadFileExtension",
	pres_presentation."downloadFileUri",
	pres_presentation."removable",
    pres_presentation."uploadCompletionNotified",
    pres_presentation."uploadUserId",
    pres_presentation."uploadTemporaryId",
    pres_presentation."uploadInProgress",
    pres_presentation."uploadCompleted",
    pres_presentation."totalPages",
    (   SELECT count(*)
        FROM pres_page
        WHERE pres_page."presentationId" = pres_presentation."presentationId"
        AND "uploadCompleted" is true
    ) as "totalPagesUploaded",
    pres_presentation."uploadErrorMsgKey",
    pres_presentation."uploadErrorDetailsJson",
    (
        SELECT pp."urlsJson"->>'thumb'
        FROM "pres_page" pp
        WHERE pp."presentationId" = pres_presentation."presentationId"
          AND pp.num = 1
        LIMIT 1
    ) as "firstPageThumbnailUrl",
    case when pres_presentation."exportToChatStatus" is not null
                and pres_presentation."exportToChatStatus" != 'EXPORTED'
                and pres_presentation."exportToChatHasError" is not true
                then true else false end "exportToChatInProgress",
    pres_presentation."exportToChatStatus",
    pres_presentation."exportToChatCurrentPage",
    pres_presentation."exportToChatHasError",
    pres_presentation."createdAt"
   FROM pres_presentation;

CREATE OR REPLACE VIEW public.v_pres_page AS
SELECT pres_presentation."meetingId",
	pres_page."presentationId",
	pres_page."pageId",
    pres_page.num,
    pres_page."urlsJson",
    pres_page.content,
    pres_page."slideRevealed",
    CASE WHEN pres_presentation."current" IS TRUE AND pres_page."current" IS TRUE THEN true ELSE false END AS "isCurrentPage",
    pres_page."xOffset",
    pres_page."yOffset" ,
    pres_page."widthRatio",
    pres_page."heightRatio",
    pres_page."width",
    pres_page."height",
    pres_page."viewBoxWidth",
    pres_page."viewBoxHeight",
    (pres_page."width" * LEAST(pres_page."maxImageWidth" / NULLIF(pres_page."width", 0), pres_page."maxImageHeight" / NULLIF(pres_page."height", 0))) AS "scaledWidth",
    (pres_page."height" * LEAST(pres_page."maxImageWidth" / NULLIF(pres_page."width", 0), pres_page."maxImageHeight" / NULLIF(pres_page."height", 0))) AS "scaledHeight",
    (pres_page."width" * pres_page."widthRatio" / 100 * LEAST(pres_page."maxImageWidth" / NULLIF(pres_page."width", 0), pres_page."maxImageHeight" / NULLIF(pres_page."height", 0))) AS "scaledViewBoxWidth",
    (pres_page."height" * pres_page."heightRatio" / 100 * LEAST(pres_page."maxImageWidth" / NULLIF(pres_page."width", 0), pres_page."maxImageHeight" / NULLIF(pres_page."height", 0))) AS "scaledViewBoxHeight",
    pres_page."uploadCompleted",
    pres_page."infiniteWhiteboard",
    pres_page."fitToWidth"
FROM pres_page
JOIN pres_presentation ON pres_presentation."presentationId" = pres_page."presentationId";

CREATE OR REPLACE VIEW public."v_pres_page_speakerNotes" AS
SELECT pres_presentation."meetingId",
    pres_page."presentationId",
    pres_page."pageId",
    pres_page.num,
    CASE WHEN pres_presentation."current" IS TRUE AND pres_page."current" IS TRUE THEN true ELSE false END AS "isCurrentPage",
    pres_page."speakerNotes",
    pres_page."speakerNotesJson",
    pres_page."slideTitle"
FROM pres_page
JOIN pres_presentation ON pres_presentation."presentationId" = pres_page."presentationId";

CREATE OR REPLACE VIEW public.v_pres_page_curr AS
SELECT pres_presentation."meetingId",
	pres_page."presentationId",
	pres_page."pageId",
    pres_presentation."name" as "presentationName",
    pres_presentation."filenameConverted" as "presentationFilenameConverted",
    pres_presentation."isDefault" as "isDefaultPresentation",
	pres_presentation."downloadable",
	case when pres_presentation."downloadable" then pres_presentation."downloadFileExtension" else null end "downloadFileExtension",
	case when pres_presentation."downloadable" then pres_presentation."downloadFileUri" else null end "downloadFileUri",
    pres_presentation."removable",
    pres_presentation."totalPages",
    pres_page.num,
    pres_page."urlsJson",
    pres_page.content,
    pres_page."slideRevealed",
    CASE WHEN pres_presentation."current" IS TRUE AND pres_page."current" IS TRUE THEN true ELSE false END AS "isCurrentPage",
    pres_page."xOffset",
    pres_page."yOffset" ,
    pres_page."widthRatio",
    pres_page."heightRatio",
    pres_page."width",
    pres_page."height",
    pres_page."viewBoxWidth",
    pres_page."viewBoxHeight",
    (pres_page."width" * LEAST(pres_page."maxImageWidth" / NULLIF(pres_page."width", 0), pres_page."maxImageHeight" / NULLIF(pres_page."height", 0))) AS "scaledWidth",
    (pres_page."height" * LEAST(pres_page."maxImageWidth" / NULLIF(pres_page."width", 0), pres_page."maxImageHeight" / NULLIF(pres_page."height", 0))) AS "scaledHeight",
    (pres_page."width" * pres_page."widthRatio" / 100 * LEAST(pres_page."maxImageWidth" / NULLIF(pres_page."width", 0), pres_page."maxImageHeight" / NULLIF(pres_page."height", 0))) AS "scaledViewBoxWidth",
    (pres_page."height" * pres_page."heightRatio" / 100 * LEAST(pres_page."maxImageWidth" / NULLIF(pres_page."width", 0), pres_page."maxImageHeight" / NULLIF(pres_page."height", 0))) AS "scaledViewBoxHeight",
    pres_page."infiniteWhiteboard",
    pres_page."fitToWidth",
    (
        select array_agg("nextPages"."urlsJson"->>'svg')
        from pres_page "nextPages"
        where "nextPages"."presentationId" = pres_page."presentationId"
        and "nextPages".num > pres_page."num"
        and "nextPages".num <= pres_page."num" + pres_presentation."preloadNextPages"
    ) "nextPagesSvg"
FROM pres_presentation
JOIN pres_page ON pres_presentation."presentationId" = pres_page."presentationId" AND pres_page."current" IS TRUE
and pres_presentation."current" IS TRUE;

CREATE UNLOGGED TABLE "pres_annotation" (
	"annotationId" varchar(100) PRIMARY KEY,
	"pageId" varchar(100) REFERENCES "pres_page"("pageId") ON DELETE CASCADE,
	"meetingId" varchar(100),
	"userId" varchar(50),
	"annotationInfo" TEXT,
	"lastUpdatedAt" timestamp with time zone
);
CREATE INDEX "idx_pres_annotation_pageId_updatedAt" ON "pres_annotation"("pageId","lastUpdatedAt");
create index "idx_pres_annotation_user_meeting" on "pres_annotation" ("userId", "meetingId");

CREATE UNLOGGED TABLE "pres_annotation_history" (
	"sequence" serial PRIMARY KEY,
	"annotationId" varchar(100),
	"pageId" varchar(100) REFERENCES "pres_page"("pageId") ON DELETE CASCADE,
	"meetingId" varchar(100),
	"userId" varchar(50),
	"annotationInfo" jsonb,
	"updatedAt" timestamp with time zone
);
CREATE INDEX "idx_pres_annotation_history_pageId" ON "pres_annotation"("pageId");
create index "idx_pres_annotation_history_user_meeting" on "pres_annotation_history" ("userId", "meetingId");
CREATE INDEX "idx_pres_annotation_history_updatedAt" ON "pres_annotation_history"("pageId", "updatedAt");

CREATE VIEW "v_pres_annotation_curr" AS
SELECT p."meetingId", pp."presentationId", pa."annotationId", pa."pageId", pa."userId", pa."annotationInfo",
pa."lastUpdatedAt", "user"."isModerator" as "userIsModerator"
FROM pres_presentation p
JOIN pres_page pp ON pp."presentationId" = p."presentationId"
JOIN pres_annotation pa ON pa."pageId" = pp."pageId"
JOIN "user" on "user"."meetingId" = pa."meetingId" and "user"."userId" = pa."userId"
WHERE p."current" IS true
AND pp."current" IS true;

CREATE VIEW "v_pres_annotation_history_curr" AS
SELECT p."meetingId", pp."presentationId", pah."pageId", pah."userId", pah."annotationId", pah."annotationInfo",
pah."updatedAt", "user"."isModerator" as "userIsModerator"
FROM pres_presentation p
JOIN pres_page pp ON pp."presentationId" = p."presentationId"
JOIN pres_annotation_history pah ON pah."pageId" = pp."pageId"
JOIN "user" on "user"."meetingId" = pah."meetingId" and "user"."userId" = pah."userId"
WHERE p."current" IS true
AND pp."current" IS true;


CREATE OR REPLACE VIEW "v_pres_presentation_uploadToken" AS
SELECT "meetingId", "presentationId", "uploadUserId", "uploadTemporaryId", "uploadToken"
FROM pres_presentation pp
WHERE "uploadInProgress" IS FALSE
AND "uploadCompleted" IS FALSE;


CREATE UNLOGGED TABLE "pres_page_cursor" (
	"pageId" varchar(100)  REFERENCES "pres_page"("pageId") ON DELETE CASCADE,
    "meetingId" varchar(100),
    "userId" varchar(50),
    "xPercent" numeric,
    "yPercent" numeric,
    "lastUpdatedAt" timestamp with time zone DEFAULT now(),
    CONSTRAINT "pres_page_cursor_pkey" PRIMARY KEY ("pageId","meetingId","userId"),
    FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_pres_page_cursor_pageId_lastUpdatedAt" on "pres_page_cursor"("pageId","lastUpdatedAt");
create index "idx_pres_page_cursor_userID" on "pres_page_cursor"("meetingId","userId");
create index "idx_pres_page_cursor_userID_rev" on "pres_page_cursor"("userId", "meetingId");

CREATE VIEW "v_pres_page_cursor" AS
SELECT pres_page."presentationId", c.*,
        CASE WHEN pres_presentation."current" IS true AND pres_page."current" IS true THEN true ELSE false END AS "isCurrentPage"
FROM pres_page_cursor c
JOIN pres_page ON pres_page."pageId" = c."pageId"
JOIN pres_presentation ON pres_presentation."presentationId" = pres_page."presentationId";


-------------------------------------------------------------------
---- Polls

CREATE UNLOGGED TABLE "poll" (
"pollId" varchar(100) PRIMARY KEY,
"meetingId" varchar(100),
"ownerId" varchar(100),
"questionText" TEXT,
"type" varchar(30),
"secret" boolean,
"multipleResponses" boolean,
"quiz" boolean,
"ended" boolean,
"published" boolean,
"publishedAt" timestamp with time zone,
"publishedShowingAnswer" boolean,
"createdAt" timestamp with time zone not null default current_timestamp,
FOREIGN KEY ("meetingId", "ownerId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
CREATE INDEX "idx_poll_meetingId_ownerId" ON "poll"("meetingId","ownerId");
CREATE INDEX "idx_poll_meetingId_active" ON "poll"("meetingId") where ended is false;

CREATE UNLOGGED TABLE "poll_option" (
	"pollId" varchar(100) REFERENCES "poll"("pollId") ON DELETE CASCADE,
	"optionId" integer,
	"optionDesc" TEXT,
	"correctOption" boolean,
	CONSTRAINT "poll_option_pkey" PRIMARY KEY ("pollId", "optionId")
);

CREATE UNLOGGED TABLE "poll_response" (
	"pollId" varchar(100),
	"optionId" integer,
	"meetingId" varchar(100),
	"userId" varchar(100),
	FOREIGN KEY ("pollId", "optionId") REFERENCES "poll_option"("pollId", "optionId") ON DELETE CASCADE,
	FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
CREATE INDEX "idx_poll_response_pollId_userId" ON "poll_response"("pollId", "meetingId", "userId");
CREATE INDEX "idx_poll_response_userId" ON "poll_response"("meetingId", "userId");
CREATE INDEX "idx_poll_response_userId_reverse" ON "poll_response"("userId", "meetingId");

CREATE OR REPLACE VIEW "v_poll_response" AS
SELECT
poll."meetingId",
poll."pollId",
poll."type",
poll."questionText",
poll."meetingId" AS "pollOwnerMeetingId",
poll."ownerId" AS "pollOwnerId",
poll."published",
o."optionId",
o."optionDesc",
case
    when poll."published" is false then o."correctOption" --when not published only presenter can see
    when poll."published" and poll."publishedShowingAnswer" then o."correctOption"
    else null
end "correctOption",
count(r."optionId") AS "optionResponsesCount",
sum(count(r."optionId")) OVER (partition by poll."pollId") "pollResponsesCount"
FROM poll
JOIN poll_option o ON o."pollId" = poll."pollId"
LEFT JOIN poll_response r ON r."pollId" = poll."pollId" AND o."optionId" = r."optionId"
GROUP BY poll."pollId", o."pollId", o."optionId"
ORDER BY poll."pollId";

CREATE VIEW "v_poll_user" AS
SELECT
poll."meetingId" AS "pollOwnerMeetingId",
poll."ownerId" AS "pollOwnerId",
u."meetingId",
u."userId",
poll."pollId",
poll."type",
poll."questionText",
array_remove(array_agg(o."optionId"), NULL) AS "optionIds",
array_remove(array_agg(o."optionDesc"), NULL) AS "optionDescIds",
CASE WHEN count(o."optionId") > 0 THEN TRUE ELSE FALSE end responded
FROM poll
JOIN v_user u ON u."meetingId" = poll."meetingId" AND "isDialIn" IS FALSE AND presenter IS FALSE
LEFT JOIN poll_response r ON r."pollId" = poll."pollId" AND r."userId" = u."userId"
LEFT JOIN poll_option o ON o."pollId" = r."pollId" AND o."optionId" = r."optionId"
WHERE u."bot" IS FALSE
GROUP BY poll."pollId", u."meetingId", u."userId";

CREATE VIEW "v_poll" AS
SELECT poll.*,
(
    -- Secret polls keep the userId only in a separate response marker row.
    SELECT count(DISTINCT response."userId")::integer
    FROM poll_response response
    WHERE response."pollId" = poll."pollId"
) AS "numResponders"
FROM poll;

CREATE VIEW v_poll_option AS
SELECT poll."meetingId", poll."pollId", o."optionId", o."optionDesc"
FROM poll_option o
JOIN poll using("pollId")
WHERE poll."type" != 'R-';

create view "v_poll_user_current" as
select "user"."meetingId", "user"."userId", "poll"."pollId", case when count(pr.*) > 0 then true else false end as responded
from "user"
join "poll" on "poll"."meetingId" = "user"."meetingId"
left join "poll_response" pr on pr."meetingId" = "user"."meetingId" and
                                pr."userId" = "user"."userId" and
                                pr."pollId" = "poll"."pollId"
group by "user"."meetingId", "user"."userId", "poll"."pollId";

--------------------------------
----External video

create unlogged table "externalVideo"(
"externalVideoId" varchar(100) primary key,
"meetingId" varchar(100) REFERENCES "meeting"("meetingId") ON DELETE CASCADE,
"externalVideoUrl" varchar(500),
"startedSharingAt" timestamp with time zone,
"stoppedSharingAt" timestamp with time zone,
"updatedAt" timestamp with time zone,
"playerPlaybackRate" numeric,
"playerCurrentTime" numeric,
"playerPlaying" boolean
);
create index "externalVideo_meetingId_current" on "externalVideo"("meetingId") WHERE "stoppedSharingAt" IS NULL;

CREATE VIEW "v_externalVideo" AS
SELECT * FROM "externalVideo"
WHERE "stoppedSharingAt" IS NULL;

--------------------------------
----Screenshare


create unlogged table "screenshare"(
"screenshareId" varchar(50) primary key,
"meetingId" varchar(100) REFERENCES "meeting"("meetingId") ON DELETE CASCADE,
"voiceConf" varchar(50),
"screenshareConf" varchar(50),
"contentType" varchar(50), --camera or screenshare
"stream" varchar(100),
"vidWidth" integer,
"vidHeight" integer,
"hasAudio" boolean,
"startedAt" timestamp with time zone,
"stoppedAt" timestamp with time zone

);
create index "screenshare_meetingId" on "screenshare"("meetingId");
create index "screenshare_meetingId_current" on "screenshare"("meetingId") WHERE "stoppedAt" IS NULL;

CREATE VIEW "v_screenshare" AS
SELECT * FROM "screenshare"
WHERE "stoppedAt" IS NULL;

--------------------------------
----Timer

CREATE UNLOGGED TABLE "timer" (
	"meetingId" varchar(100) PRIMARY KEY REFERENCES "meeting"("meetingId") ON DELETE CASCADE,
	"stopwatch" boolean,
	"running" boolean,
	"elapsed" boolean,
	"active" boolean,
	"time" bigint,
	"accumulated" bigint,
    "startedAt" bigint,
	"songTrack" varchar(50)
);


CREATE OR REPLACE VIEW "v_timer" AS
SELECT
     "meetingId",
     "stopwatch",
     "running",
     "elapsed",
     "active",
     "time",
     "accumulated",
     "startedAt",
     "songTrack"
 FROM "timer";

------------------------------------
----breakoutRoom


CREATE UNLOGGED TABLE "breakoutRoom" (
	"breakoutRoomMeetingId"    varchar(100) NOT NULL PRIMARY KEY, --it is the meetingId of the created meeting
	"meetingId"                 varchar(100) REFERENCES "meeting"("meetingId") ON DELETE CASCADE,
	"breakoutRoomExternalId"    varchar(100),
	"sequence"                  numeric,
	"name"                      text,
	"shortName"                 text,
	"isDefaultName"             bool,
	"freeJoin"                  bool,
	"createdAt"                 timestamp with time zone,
	"startedAt"                 timestamp with time zone,
	"endedAt"                   timestamp with time zone,
	"durationInSeconds"         int4,
	"sendInvitationToModerators" bool,
	"captureNotes"              bool,
	"captureSlides"             bool
);

CREATE INDEX "idx_breakoutRoom_meetingId" ON "breakoutRoom"("meetingId", "breakoutRoomExternalId");
CREATE INDEX "idx_breakoutRoom_pk_ended" ON "breakoutRoom"("breakoutRoomMeetingId") where "endedAt" is null;
CREATE INDEX "idx_breakoutRoom_meetingId_ended" ON "breakoutRoom"("meetingId") where "endedAt" is null;


CREATE UNLOGGED TABLE "breakoutRoom_user" (
	"breakoutRoomMeetingId" varchar(100) NOT NULL REFERENCES "breakoutRoom"("breakoutRoomMeetingId") ON DELETE CASCADE,
	"breakoutRoomUserId" varchar(50), --populated when user join in the meeting (the moment the userId is created)
	"meetingId" varchar(100),
    "userId" varchar(50),
	"joinURL" text,
	"assignedAt" timestamp with time zone,
	"joinedAt" timestamp with time zone,
	"inviteDismissedAt" timestamp with time zone,
	"userJoinedSomeRoomAt" timestamp with time zone,
	"isLastAssignedRoom" boolean,
	"isLastJoinedRoom" boolean,
	"isUserCurrentlyInRoom" boolean not null default false,
	CONSTRAINT "breakoutRoom_user_pkey" PRIMARY KEY ("breakoutRoomMeetingId", "meetingId", "userId"),
	FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_breakoutRoom_user_meeting_user" on "breakoutRoom_user" ("meetingId", "userId");
create index "idx_breakoutRoom_user_user_meeting" on "breakoutRoom_user" ("userId", "meetingId");
create index "idx_breakoutRoom_user_meeting_user_assigned" on "breakoutRoom_user" ("meetingId", "userId") where "assignedAt" is not null;
create index "idx_breakoutRoom_user_meeting_user_currentlyInRoom" on "breakoutRoom_user" ("meetingId", "userId") where "isUserCurrentlyInRoom" is true;
create index "idx_breakoutRoom_user_meeting_user_lastJoinedRoom" on "breakoutRoom_user" ("meetingId", "userId") where "isLastJoinedRoom" is true;
create index "idx_breakoutRoom_user_meeting_user_lastAssignedRoom" on "breakoutRoom_user" ("meetingId", "userId") where "isLastAssignedRoom" is true;

ALTER TABLE "breakoutRoom_user" ADD COLUMN "showInvitation" boolean GENERATED ALWAYS AS (
    CASE WHEN
            "isLastAssignedRoom" IS true
            and "isUserCurrentlyInRoom" is not true
            AND ("joinedAt" is null or "assignedAt" > "joinedAt")
            AND ("userJoinedSomeRoomAt" is null or "assignedAt" > "userJoinedSomeRoomAt")
            AND ("inviteDismissedAt" is null or "assignedAt" > "inviteDismissedAt")
        THEN true
        ELSE false
        END) STORED;
       --AND ("isModerator" is false OR "sendInvitationToModerators")

create index "idx_breakoutRoom_user_meeting_user_invitation" on "breakoutRoom_user" ("meetingId", "userId") where "showInvitation" is true;

--Trigger to populate `isLastAssignedRoom` and `isLastJoinedRoom`
CREATE OR REPLACE FUNCTION "ins_upd_del_breakoutRoom_user_trigger_func"() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        -- Determine the latest assigned room and latest joined room for the remaining rows
        PERFORM
            set_last_room(OLD."meetingId", OLD."userId");
    ELSE
        -- For INSERT or UPDATE
        PERFORM
            set_last_room(NEW."meetingId", NEW."userId");
    END IF;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION set_last_room(meetingId varchar(100), userId varchar(50)) RETURNS VOID AS $$
DECLARE
    "latestAssignedRoomId" varchar(100);
    "latestJoinedRoomId" varchar(100);
    "latestJoinedAt" timestamp with time zone;
BEGIN
    SELECT "breakoutRoomMeetingId"
    INTO "latestAssignedRoomId"
    FROM "breakoutRoom_user"
    WHERE "meetingId" = meetingId
      AND "userId" = userId
      AND "assignedAt" IS NOT NULL
    ORDER BY "assignedAt" DESC NULLS LAST
    LIMIT 1;

    SELECT "breakoutRoomMeetingId"
    INTO "latestJoinedRoomId"
    FROM "breakoutRoom_user"
    WHERE "meetingId" = meetingId
      AND "userId" = userId
      AND "joinedAt" IS NOT NULL
    ORDER BY "joinedAt" DESC NULLS LAST
    LIMIT 1;

    UPDATE "breakoutRoom_user" bu
    SET "isLastAssignedRoom" = CASE
            WHEN "latestAssignedRoomId" IS NOT NULL AND bu."breakoutRoomMeetingId" = "latestAssignedRoomId" THEN TRUE
            ELSE FALSE
        END,
        "isLastJoinedRoom" = CASE
            WHEN "latestJoinedRoomId" IS NOT NULL AND bu."breakoutRoomMeetingId" = "latestJoinedRoomId" THEN TRUE
            ELSE FALSE
        END
    WHERE bu."meetingId" = meetingId
      AND bu."userId" = userId
      AND (bu."isLastAssignedRoom" IS DISTINCT FROM (CASE WHEN "latestAssignedRoomId" IS NOT NULL AND bu."breakoutRoomMeetingId" = "latestAssignedRoomId" THEN TRUE ELSE FALSE END)
       OR bu."isLastJoinedRoom" IS DISTINCT FROM (CASE WHEN "latestJoinedRoomId" IS NOT NULL AND bu."breakoutRoomMeetingId" = "latestJoinedRoomId" THEN TRUE ELSE FALSE END));

       --userJoinedSomeRoomAt
       SELECT max("joinedAt")
           INTO "latestJoinedAt"
           from "breakoutRoom_user" bru
           where bru."meetingId" = meetingId
           and bru."userId" = userId;

       update "breakoutRoom_user" set "userJoinedSomeRoomAt" = "latestJoinedAt"
          where "breakoutRoom_user"."meetingId" = meetingId
          and "breakoutRoom_user"."userId" = userId
          and "breakoutRoom_user"."userJoinedSomeRoomAt" is distinct from "latestJoinedAt";
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "ins_upd_del_breakoutRoom_user_trigger"
AFTER INSERT OR UPDATE OR DELETE ON "breakoutRoom_user"
FOR EACH ROW EXECUTE FUNCTION "ins_upd_del_breakoutRoom_user_trigger_func"();


CREATE OR REPLACE FUNCTION "update_bkroom_isUserCurrentlyInRoom_trigger_func"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."currentlyInMeeting" <> OLD."currentlyInMeeting"
    AND NEW."userId" <> ''
    THEN
        update "breakoutRoom_user" set "isUserCurrentlyInRoom" = NEW."currentlyInMeeting"
        where "breakoutRoom_user"."breakoutRoomMeetingId" = NEW."meetingId"
        and "breakoutRoom_user"."breakoutRoomUserId" = NEW."userId";
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "update_bkroom_isUserCurrentlyInRoom_trigger" AFTER UPDATE OF "currentlyInMeeting" ON "user"
    FOR EACH ROW EXECUTE FUNCTION "update_bkroom_isUserCurrentlyInRoom_trigger_func"();

CREATE OR REPLACE VIEW "v_breakoutRoom" AS
SELECT bu."meetingId" as "userMeetingId", bu."userId", b."meetingId", b."breakoutRoomMeetingId", b."freeJoin",
            b."sequence", b."name", b."isDefaultName",
            b."shortName", b."startedAt", b."endedAt", b."durationInSeconds", b."sendInvitationToModerators",
            bu."assignedAt", bu."joinURL", bu."inviteDismissedAt",
            bu."isLastAssignedRoom", bu."isLastJoinedRoom", bu."isUserCurrentlyInRoom", bu."showInvitation",
            bu."joinedAt", bu."joinedAt" is not null as "hasJoined"
    FROM "breakoutRoom_user" bu
    JOIN "breakoutRoom" b ON b."breakoutRoomMeetingId" = bu."breakoutRoomMeetingId" and b."endedAt" IS NULL
    --JOIN  bu ON bu."meetingId" = u."meetingId" AND bu."userId" = u."userId" AND bu."breakoutRoomMeetingId" = b."breakoutRoomMeetingId"
    ;

CREATE OR REPLACE VIEW "v_breakoutRoom_commonProperties" AS
SELECT DISTINCT ON ("meetingId", "freeJoin", "durationInSeconds", "sendInvitationToModerators", "captureNotes", "captureSlides")
"meetingId" as "meetingId", "freeJoin", "durationInSeconds", "sendInvitationToModerators",
"captureNotes", "captureSlides", "startedAt"
FROM "breakoutRoom"
WHERE "endedAt" IS null;

--view used to restore last breakout rooms
CREATE OR REPLACE VIEW "v_breakoutRoom_createdLatest" AS
select "meetingId", "breakoutRoomMeetingId", "sequence", "name", "shortName", "isDefaultName", "durationInSeconds", "freeJoin",
		"sendInvitationToModerators", "captureNotes", "captureSlides", "createdAt", "startedAt", "endedAt"
from "breakoutRoom"
where "createdAt" = (
					select max("createdAt")
					from "breakoutRoom" bkr
					where bkr."meetingId" = "breakoutRoom"."meetingId"
					);

CREATE OR REPLACE VIEW "v_breakoutRoom_assignedUser" AS
SELECT "meetingId", "breakoutRoomMeetingId", "userMeetingId", "userId",
        "isLastAssignedRoom", "assignedAt", "inviteDismissedAt", "isLastJoinedRoom", "hasJoined", "joinedAt", "isUserCurrentlyInRoom"
FROM "v_breakoutRoom"
WHERE "assignedAt" IS NOT NULL;

CREATE OR REPLACE VIEW "v_user_breakoutRoom_lastJoinedRoom" AS
select "breakoutRoom_user"."meetingId", "breakoutRoom_user"."userId", "breakoutRoom_user"."breakoutRoomMeetingId", "breakoutRoom_user"."isUserCurrentlyInRoom",
		"breakoutRoom"."sequence", "breakoutRoom"."shortName", "breakoutRoom"."isDefaultName"
from "breakoutRoom_user"
join "breakoutRoom" on "breakoutRoom"."breakoutRoomMeetingId" = "breakoutRoom_user"."breakoutRoomMeetingId"
where "breakoutRoom_user"."isLastJoinedRoom" is true;

CREATE OR REPLACE VIEW "v_user_current_breakoutRoom_lastJoinedRoom" AS
select "breakoutRoom_user"."meetingId", "breakoutRoom_user"."userId", "breakoutRoom_user"."breakoutRoomMeetingId", "breakoutRoom_user"."isUserCurrentlyInRoom",
		"breakoutRoom"."sequence", "breakoutRoom"."shortName", "breakoutRoom"."isDefaultName"
from "breakoutRoom_user"
join "breakoutRoom" on "breakoutRoom"."breakoutRoomMeetingId" = "breakoutRoom_user"."breakoutRoomMeetingId"
where "breakoutRoom_user"."isLastJoinedRoom" is true;

CREATE OR REPLACE VIEW "v_user_breakoutRoom_lastAssignedRoom" AS
select "breakoutRoom_user"."meetingId", "breakoutRoom_user"."userId", "breakoutRoom_user"."breakoutRoomMeetingId", "breakoutRoom_user"."isUserCurrentlyInRoom",
		"breakoutRoom"."sequence", "breakoutRoom"."shortName", "breakoutRoom"."isDefaultName"
from "breakoutRoom_user"
join "breakoutRoom" on "breakoutRoom"."breakoutRoomMeetingId" = "breakoutRoom_user"."breakoutRoomMeetingId"
where "breakoutRoom_user"."isLastAssignedRoom" is true;

CREATE OR REPLACE VIEW "v_user_current_breakoutRoom_lastAssignedRoom" AS
select "breakoutRoom_user"."meetingId", "breakoutRoom_user"."userId", "breakoutRoom_user"."breakoutRoomMeetingId", "breakoutRoom_user"."isUserCurrentlyInRoom",
		"breakoutRoom"."sequence", "breakoutRoom"."shortName", "breakoutRoom"."isDefaultName"
from "breakoutRoom_user"
join "breakoutRoom" on "breakoutRoom"."breakoutRoomMeetingId" = "breakoutRoom_user"."breakoutRoomMeetingId"
where "breakoutRoom_user"."isLastAssignedRoom" is true;

CREATE OR REPLACE VIEW "v_breakoutRoom_participant" as
SELECT DISTINCT
        "meetingId",
        "breakoutRoomMeetingId",
        "userMeetingId",
        "userId",
        false as "isAudioOnly"
FROM "v_breakoutRoom"
WHERE "isUserCurrentlyInRoom" IS TRUE
union --include users that joined only with audio
select parent_user."meetingId" as "meetingId",
        bk_user."meetingId" as "breakoutRoomMeetingId",
        parent_user."meetingId" as "userMeetingId",
        parent_user."userId",
        true as "isAudioOnly"
from "user" parent_user
join "user" bk_user on parent_user."userId" = bk_user."userId"
                    and bk_user."transferredFromParentMeeting" is true
                    and bk_user."currentlyInMeeting" is true
where parent_user."transferredFromParentMeeting" is false;

create index on "user"("userId") where "transferredFromParentMeeting" is true and "currentlyInMeeting" is true;
create index on "user"("meetingId") where "transferredFromParentMeeting" is false;

--view to monitor users activity in the breakout room
CREATE OR REPLACE VIEW "v_breakoutRoom_user_activity" as
select u."userId", u."meetingId", u."breakoutRoomMeetingId", a."bucketTime", a."activityName", a.count
from "breakoutRoom_user" u
left join "user_activity" a on a."meetingId" = u."breakoutRoomMeetingId" and a."userId" = u."breakoutRoomUserId";

create or replace view "v_breakoutRoom_activity" as
select a."meetingId", a."bucketTime", a."activityName", sum(coalesce(a.count,0)) as "total"
from "user_activity" a
group by a."meetingId", a."bucketTime", a."activityName";

--SELECT DISTINCT br."meetingId", br."breakoutRoomMeetingId", "user"."meetingId", "user"."userId"
--FROM v_user "user"
--JOIN "meeting" m using("meetingId")
--JOIN "v_meeting_breakoutPolicies" vmbp using("meetingId")
--JOIN "breakoutRoom" br ON br."meetingId" = vmbp."parentId" AND br."breakoutRoomExternalId" = m."extId";

--User to update "inviteDismissedAt" via Mutation
--TODO check if it is being used
CREATE OR REPLACE VIEW "v_breakoutRoom_user" AS
SELECT bu.*
FROM "breakoutRoom_user" bu
where bu."breakoutRoomMeetingId" in (
    select b."breakoutRoomMeetingId"
    from "user" u
    join "breakoutRoom" b on b."meetingId" = u."meetingId" and b."endedAt" is null
    where u."meetingId" = bu."meetingId"
    and u."userId" = bu."userId"
);

CREATE OR REPLACE VIEW "v_breakoutRoom_user_summary" AS
select u."meetingId",
		u."userId",
		count(b."breakoutRoomMeetingId") as "totalOfBreakoutRooms",
		sum(case when b."breakoutRoomMeetingId" is not null and bru."isUserCurrentlyInRoom" then 1 else 0 end) as "totalOfIsUserCurrentlyInRoom",
		sum(case when b."breakoutRoomMeetingId" is not null and bru."showInvitation" then 1 else 0 end) as "totalOfShowInvitation",
		sum(case when b."breakoutRoomMeetingId" is not null and bru."joinURL" is not null then 1 else 0 end) as "totalOfJoinURL"
from "user" u
left join "breakoutRoom_user" bru on bru."meetingId" = u."meetingId" and bru."userId" = u."userId"
left join "breakoutRoom" b on b."breakoutRoomMeetingId" = bru."breakoutRoomMeetingId" and b."endedAt" is null
group by u."meetingId", u."userId";

------------------------------------
----sharedNotes

create unlogged table "sharedNotes" (
    "meetingId" varchar(100) references "meeting"("meetingId") ON DELETE CASCADE,
    "sharedNotesExtId" varchar(25),
    "padId" varchar(100),
    "model" varchar(25),
    "name" varchar(25),
    "pinned" boolean,
    constraint "pk_sharedNotes" primary key ("meetingId", "sharedNotesExtId")
);
create index "idx_sharedNotes_pk_reverse" on "sharedNotes"("sharedNotesExtId", "meetingId");

create unlogged table "sharedNotes_rev" (
	"meetingId" varchar(100) references "meeting"("meetingId") ON DELETE CASCADE,
	"sharedNotesExtId" varchar(25),
	"rev" integer,
	"userId" varchar(50),
	"createdAt" timestamp with time zone,
	constraint "pk_sharedNotes_rev" primary key ("meetingId", "sharedNotesExtId", "rev"),
	FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE SET NULL
);
create index "idx_sharedNotes_rev_pk_reverse" on "sharedNotes_rev"("sharedNotesExtId", "meetingId");
create index "idx_sharedNotes_rev_user_meeting" on "sharedNotes_rev"("userId", "meetingId");
--create view "v_sharedNotes_rev" as select * from "sharedNotes_rev";

create view "v_sharedNotes" as
SELECT sn.*, max(snr."createdAt") "lastUpdatedAt"
FROM "sharedNotes" sn
LEFT JOIN "sharedNotes_rev" snr ON snr."meetingId" = sn."meetingId" AND snr."sharedNotesExtId" = sn."sharedNotesExtId"
GROUP BY sn."meetingId", sn."sharedNotesExtId";

----------------------

CREATE OR REPLACE VIEW "v_current_time" AS
SELECT
	current_timestamp AS "currentTimestamp",
	FLOOR(EXTRACT(EPOCH FROM current_timestamp) * 1000)::bigint AS "currentTimeMillis";

------------------------------------
----caption

CREATE UNLOGGED TABLE "caption_locale" (
    "meetingId" varchar(100) NOT NULL REFERENCES "meeting"("meetingId") ON DELETE CASCADE,
    "locale" varchar(15) NOT NULL,
    "captionType" varchar(100) NOT NULL, --Audio Transcription or Typed Caption
    "createdBy" varchar(50),
    "createdAt" timestamp with time zone default current_timestamp,
    "updatedAt" timestamp with time zone,
    CONSTRAINT "caption_locale_pk" primary key ("meetingId","locale","captionType"),
    FOREIGN KEY ("meetingId", "createdBy") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_caption_locale_pk_reverse_b" on "caption_locale"("captionType","meetingId","locale");

CREATE UNLOGGED TABLE "caption" (
    "captionId" varchar(100) NOT NULL PRIMARY KEY,
    "meetingId" varchar(100) NOT NULL REFERENCES "meeting"("meetingId") ON DELETE CASCADE,
    "captionType" varchar(100) NOT NULL, --Audio Transcription or Typed Caption
    "userId" varchar(50),
    "locale" varchar(15),
    "captionText" text,
    "createdAt" timestamp with time zone,
    FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_caption_pk_reverse" on "caption"("userId","meetingId");

CREATE OR REPLACE FUNCTION "update_caption_locale_owner_func"() RETURNS TRIGGER AS $$
BEGIN
    WITH upsert AS (
        UPDATE "caption_locale" SET
        "createdBy" = NEW."userId",
        "updatedAt" = current_timestamp
        WHERE "meetingId"=NEW."meetingId" AND "locale"=NEW."locale" AND "captionType"= NEW."captionType"
    RETURNING *)
    INSERT INTO "caption_locale"("meetingId","locale","captionType","createdBy")
    SELECT NEW."meetingId", NEW."locale", NEW."captionType", NEW."userId"
    WHERE NOT EXISTS (SELECT * FROM upsert);

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "insert_caption_trigger" BEFORE INSERT ON "caption" FOR EACH ROW
EXECUTE FUNCTION "update_caption_locale_owner_func"();

create index idx_caption on caption("meetingId","locale","createdAt");
create index idx_caption_captionType on caption("meetingId","locale","captionType","createdAt");

CREATE OR REPLACE VIEW "v_caption" AS
SELECT *
FROM "caption"
WHERE "createdAt" > current_timestamp - INTERVAL '5 seconds';

--------See all captions from a meeting
CREATE OR REPLACE VIEW "v_caption_history" AS
SELECT *
FROM "caption";

CREATE OR REPLACE VIEW "v_caption_activeLocales" AS
select distinct "meetingId", "locale", "createdBy", "captionType"
from "caption_locale";

create index "idx_caption_typed_activeLocales" on "caption"("meetingId","locale","userId") where "captionType" = 'TYPED';

------------------------------------
----

CREATE UNLOGGED TABLE "layout" (
	"meetingId" 			varchar(100) primary key references "meeting"("meetingId") ON DELETE CASCADE,
	"currentLayoutType"     varchar(100),
	"presentationMinimized" boolean,
	"cameraDockIsResizing"	boolean,
	"cameraDockPlacement" 	varchar(100),
	"cameraDockAspectRatio" numeric,
	"cameraWithFocus" 		varchar(255),
	"propagateLayout" 		boolean,
	"screenshareAsContent" 	boolean,
	"hideUsersWithoutCamera" boolean default false,
    "setByUserId"           varchar(50),
	"updatedAt" 			timestamp with time zone
);

CREATE VIEW "v_layout" AS
SELECT * FROM "layout";

------------------------------------
----

CREATE UNLOGGED TABLE "notification" (
	"notificationId"        serial primary key,
	"meetingId" 			varchar(100) references "meeting"("meetingId") ON DELETE CASCADE,
	"notificationType"      varchar(100),
	"icon"                  varchar(100),
	"messageId"             varchar(100),
	"messageDescription"    varchar(100),
	"messageValues"         jsonb,
	"role"                  varchar(100), --MODERATOR, PRESENTER, VIEWER
	"userMeetingId"         varchar(100),
	"userId"                varchar(50),
	"createdAt"             timestamp with time zone DEFAULT current_timestamp,
	FOREIGN KEY ("userMeetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
create index "idx_notification_user_meeting" on "notification" ("userId", "meetingId", "createdAt");
create index "idx_notification_meeting_user" on "notification" ("meetingId", "userId", "createdAt");

create or replace VIEW "v_notification" AS
select 	u."meetingId",
        u."userId",
		n."notificationId",
		n."notificationType",
		n."icon",
		n."messageId",
		n."messageDescription",
		n."messageValues",
		n."role",
		case when n."userId" = u."userId" then true else false end "isSingleUserNotification",
		n."createdAt"
from notification n
join "user" u on n."meetingId" = u."meetingId" and (n."userId" is null or n."userId" = u."userId")
where  (
            n."role" is null or
            n."role" = u."role" or
            (n."role" = 'PRESENTER' and u.presenter is true)
		)
and n."createdAt" > u."registeredAt"
and n."createdAt" > current_timestamp - '5 seconds'::interval;

create index idx_notification on notification("meetingId","userId","role","createdAt");

-- ========== Plugin tables

create unlogged table "plugin" (
	"meetingId" varchar(100),
	"name" varchar(100),
    "loggerSettings" jsonb,
    "localesBaseUrl" varchar(500),
	"javascriptEntrypointUrl" varchar(500),
	"javascriptEntrypointIntegrity" varchar(500),
	"loadFailureReason" varchar(500),
	"loadFailureSource" varchar(50),
    CONSTRAINT "plugin_pk" PRIMARY KEY ("meetingId","name"),
    FOREIGN KEY ("meetingId") REFERENCES "meeting"("meetingId") ON DELETE CASCADE
);

create view "v_plugin" as select * from "plugin";

--------------------------------
---Plugins Data Channel
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE UNLOGGED TABLE "pluginDataChannelEntry" (
	"meetingId" varchar(100) references "meeting"("meetingId") ON DELETE CASCADE,
	"pluginName" varchar(255),
	"channelName" varchar(255),
	"entryId" varchar(50) DEFAULT uuid_generate_v4(),
    "subChannelName" varchar(255),
	"payloadJson" jsonb,
	"createdBy" varchar(50),
	"toRoles" varchar[], --MODERATOR, VIEWER, PRESENTER
	"toUserIds" varchar[],
	"createdAt" timestamp with time zone DEFAULT current_timestamp,
	"updatedAt" timestamp with time zone DEFAULT current_timestamp,
	"deletedAt" timestamp with time zone,
	CONSTRAINT "pluginDataChannel_pkey" PRIMARY KEY ("meetingId","pluginName","channelName","entryId", "subChannelName"),
	FOREIGN KEY ("meetingId", "createdBy") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);

ALTER TABLE "pluginDataChannelEntry"
ADD COLUMN "isPublic" boolean
GENERATED ALWAYS AS (
    (
        COALESCE(array_length("toUserIds", 1), 0) = 0
        AND COALESCE(array_length("toRoles", 1), 0) = 0
    )
) STORED;

create index "idx_pluginDataChannelEntry_public" ON "pluginDataChannelEntry"("meetingId", "createdAt" DESC NULLS FIRST) where "deletedAt" is null and "isPublic" is true;
create index "idx_pluginDataChannelEntry_private" ON "pluginDataChannelEntry"("meetingId", "createdAt" DESC NULLS FIRST) where "deletedAt" is null and "isPublic" is false;

CREATE OR REPLACE VIEW "v_pluginDataChannelEntry_private" AS
SELECT u."meetingId", u."userId", m."pluginName", m."channelName", m."subChannelName", m."entryId", m."payloadJson", m."createdBy", m."toRoles", m."createdAt", m."updatedAt"
FROM "user" u
JOIN "pluginDataChannelEntry" m ON m."meetingId" = u."meetingId"
			AND (u."userId" = ANY(m."toUserIds")
				OR u."role" = ANY(m."toRoles")
				OR (u."presenter" AND 'PRESENTER' = ANY(m."toRoles"))
				)
WHERE "deletedAt" is null
AND "isPublic" is false;

CREATE OR REPLACE VIEW "v_pluginDataChannelEntry_public" AS
SELECT "meetingId", "pluginName", "channelName", "subChannelName", "entryId", "payloadJson", "createdBy", "toRoles", "createdAt", "updatedAt"
FROM "pluginDataChannelEntry"
WHERE "deletedAt" is null
AND "isPublic" is true;

------------------------


create view "v_meeting_componentsFlags" as
select "meeting"."meetingId",
        (case
            when NULLIF("durationInSeconds",0) is null then false
            when current_timestamp + (
                SELECT coalesce(("clientSettingsJson"->'public'->'app'->'remainingTimeThresholdInMinutes')::int, 6) * '1 minute'::interval
                FROM "meeting_clientSettings" mcs
                WHERE mcs."meetingId" = "meeting"."meetingId"
            ) > ("createdAt" + ("durationInSeconds" * '1 second'::interval)) then true
            else false
        end) "showRemainingTime",
        exists (
            select 1
            from "breakoutRoom"
            where "breakoutRoom"."meetingId" = "meeting"."meetingId"
            and "endedAt" is null
        ) as "hasBreakoutRoom",
        exists (
            select 1
            from "poll"
            where "poll"."meetingId" = "meeting"."meetingId"
            and "ended" is false
            and "published" is false
        ) as "hasPoll",
        exists (
            select 1
            from "timer"
            where "timer"."meetingId" = "meeting"."meetingId"
            and "active" is true
        ) as "hasTimer",
        exists (
            select 1
            from "v_screenshare"
            where "v_screenshare"."meetingId" = "meeting"."meetingId"
            and "contentType" = 'screenshare'
        ) as "hasScreenshare",
        exists (
            select 1
            from "v_screenshare"
            join "v_layout" on "v_layout"."meetingId" = "v_screenshare"."meetingId" and "v_layout"."screenshareAsContent" is true
            where "v_screenshare"."meetingId" = "meeting"."meetingId"
            and "contentType" = 'screenshare'
        ) as "hasScreenshareAsContent",
        exists (
            select 1
            from "v_screenshare"
            where "v_screenshare"."meetingId" = "meeting"."meetingId"
            and "contentType" = 'camera'
        ) as "hasCameraAsContent",
        exists (
            select 1
            from "v_externalVideo"
            where "v_externalVideo"."meetingId" = "meeting"."meetingId"
        ) as "hasExternalVideo",
        exists (
            select 1
            from "v_caption_activeLocales"
            where "v_caption_activeLocales"."meetingId" = "meeting"."meetingId"
        ) as "hasCaption",
        exists (
            select 1
            from "sharedNotes"
            where "sharedNotes"."meetingId" = "meeting"."meetingId"
            and "sharedNotesExtId" = 'notes'
        ) as "hasSharedNotes",
        exists (
            select 1
            from "sharedNotes"
            where "sharedNotes"."meetingId" = "meeting"."meetingId"
            and "sharedNotes"."pinned" is true
        ) as "isSharedNotesPinned",
        exists (
            select 1
            from "v_pres_page_curr"
            where "v_pres_page_curr"."meetingId" = "meeting"."meetingId"
        ) as "hasCurrentPresentation"
from "meeting";

------------------------
----LiveKit
-- Note: in LK, roomName is the unique identifier for a room. In our case, it is
-- the BBB meeting ID for the meeting that owns this LK room.
CREATE UNLOGGED TABLE "user_livekit_room" (
    "meetingId"   varchar(100) NOT NULL,
    "userId"      varchar(50)  NOT NULL,
    "roomName"    varchar(255) NOT NULL,
    "purpose"     varchar(64)  NOT NULL,
    "token"       TEXT,
    CONSTRAINT "user_livekit_room_pkey" PRIMARY KEY ("meetingId", "userId", "roomName"),
    FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId","userId") ON DELETE CASCADE
);
-- No secondary index: the PK btree serves (meetingId) and
-- (meetingId, userId) prefix lookups (Hasura per-user filter, sweeps).
CREATE VIEW  "v_user_livekit_room" AS SELECT * FROM "user_livekit_room";

CREATE UNLOGGED TABLE "user_fileUploadToken" (
    "meetingId" varchar(100) NOT NULL,
    "userId" varchar(50) NOT NULL,
    "requestId" uuid NOT NULL,
    "token" text NOT NULL DEFAULT '',
    "errorCode" varchar(64) NOT NULL DEFAULT '',
    "createdAt" timestamp with time zone NOT NULL DEFAULT current_timestamp,
    CONSTRAINT "user_fileUploadToken_pkey" PRIMARY KEY ("meetingId", "userId", "requestId"),
    FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId", "userId") ON DELETE CASCADE
);
CREATE VIEW "v_user_fileUploadToken" AS SELECT * FROM "user_fileUploadToken";

CREATE UNLOGGED TABLE "mediaGroup" (
	"meetingId" 			varchar(100),
	"groupId"					varchar(100),
	"mediaType"				varchar(50) NOT NULL,
	"locked"					boolean NOT NULL DEFAULT false,
	"record"					boolean NOT NULL DEFAULT false,
	"createdBy"				varchar(50),
	CONSTRAINT "mediaGroup_pkey" PRIMARY KEY ("meetingId", "groupId"),
	FOREIGN KEY ("meetingId") REFERENCES "meeting"("meetingId") ON DELETE CASCADE
);

CREATE VIEW "v_mediaGroup" AS SELECT * FROM "mediaGroup";

CREATE UNLOGGED TABLE "user_mediaGroup" (
	"meetingId"					varchar(100),
	"userId"						varchar(50),
	"groupId"						varchar(100),
	"sender"						boolean NOT NULL DEFAULT false,
	"receiver"					boolean NOT NULL DEFAULT false,
	"active"						boolean NOT NULL DEFAULT false,
	"createdAt"					timestamp with time zone NOT NULL DEFAULT current_timestamp,
	CONSTRAINT "user_mediaGroup_pkey" PRIMARY KEY ("meetingId", "userId", "groupId"),
	FOREIGN KEY ("meetingId", "groupId") REFERENCES "mediaGroup"("meetingId", "groupId") ON DELETE CASCADE,
	FOREIGN KEY ("meetingId", "userId") REFERENCES "user"("meetingId", "userId") ON DELETE CASCADE
);

CREATE INDEX "idx_user_mediaGroup_userId_reverse" ON "user_mediaGroup"("userId", "meetingId");
CREATE INDEX "idx_user_mediaGroup_groupId_sender_receiver" ON "user_mediaGroup"("meetingId", "groupId", "sender", "receiver");
CREATE INDEX "idx_user_mediaGroup_createdAt" ON "user_mediaGroup"("meetingId", "createdAt", "userId", "groupId");

CREATE OR REPLACE VIEW "v_user_mediaGroup" AS SELECT umg.*, mg."mediaType"
FROM "user_mediaGroup" umg
JOIN "mediaGroup" mg ON mg."meetingId" = umg."meetingId" AND mg."groupId" = umg."groupId";

-- Workaround to prevent Hasura from appending "OR IS NULL" to filters on view columns
-- By marking certain columns in views as NOT NULL, Hasura treats them as non-nullable and avoids adding unnecessary null checks
-- This updates columns commonly used in filters (e.g., IDs, sessionToken, isModerator) across all views (tables starting with "v_")
UPDATE pg_attribute
SET attnotnull = true
WHERE attrelid IN (
  SELECT c.oid
  FROM pg_class c
  JOIN pg_namespace  n ON n.oid = c.relnamespace
  where c.relkind LIKE 'v' --view only
  and c.relname LIKE 'v_%' --view only
  and n.nspname = 'public' -- restrict to public schema
)
AND (attname ~ 'Id$' or attname in ('sessionToken', 'isModerator'))
AND attnotnull IS FALSE; -- skip already set
