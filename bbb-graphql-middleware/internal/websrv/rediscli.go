package websrv

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"bbb-graphql-middleware/config"
	"bbb-graphql-middleware/internal/common"
	streamingserver "bbb-graphql-middleware/internal/streaming_server"

	"github.com/redis/go-redis/v9"
	log "github.com/sirupsen/logrus"
)

var (
	redisClient     *redis.Client
	redisClientOnce sync.Once
)

// GetRedisConn returns the shared Redis client, building it on first use.
//
// Built here rather than at package initialisation so that importing this package does not read
// the config file.
func GetRedisConn() *redis.Client {
	redisClientOnce.Do(func() {
		cfg := config.GetConfig()
		redisClient = redis.NewClient(&redis.Options{
			Addr:     fmt.Sprintf("%s:%d", cfg.Redis.Host, cfg.Redis.Port),
			Password: cfg.Redis.Password,
			DB:       0,
		})
	})

	return redisClient
}

var allowedMessages = []string{
	"ForceUserGraphqlReconnectionSysMsg",
	"ForceUserGraphqlDisconnectionSysMsg",
	"CheckGraphqlMiddlewareAlivePingSysMsg",
	"SendCursorPositionEvtMsg",
	"SendWhiteboardStrokeEvtMsg",
	"SetCurrentPageEvtMsg",
	"NotifyAllInMeetingEvtMsg",
	"NotifyUserInMeetingEvtMsg",
	"NotifyRoleInMeetingEvtMsg",
	"GroupChatMessageBroadcastEvtMsg",
	"ModifyWhiteboardAccessEvtMsg",
	"UserVoiceStateEvtMsg",
	"UserLeftMeetingEvtMsg",
	"MeetingEndedEvtMsg",
	"LockSettingsInMeetingChangedEvtMsg",
}

// WaitForRedisSubscription retries with a fresh PubSub connection until Redis confirms the subscription.
func WaitForRedisSubscription() *redis.PubSub {
	log := log.WithField("_routine", "WaitForRedisSubscription")

	ctx := context.Background()
	const redisChannel = "from-akka-apps-redis-channel"

	subscriber := GetRedisConn().Subscribe(ctx, redisChannel)

	for {
		raw, err := subscriber.Receive(ctx)
		if err != nil {
			log.Warnf("waiting for Redis subscription to %s, retrying in 1s: %v", redisChannel, err)
			subscriber.Close()
			time.Sleep(time.Second)
			subscriber = GetRedisConn().Subscribe(ctx, redisChannel)
			continue
		}

		if _, ok := raw.(*redis.Subscription); ok {
			log.Infof("subscribed to %s", redisChannel)
			break
		}
	}

	return subscriber
}

func ListenRedisMessages(subscriber *redis.PubSub) {
	log := log.WithField("_routine", "ListenRedisMessages")

	ctx := context.Background()

	for {
		raw, err := subscriber.Receive(ctx)
		if err != nil {
			log.Fatalf("lost Redis subscription to from-akka-apps-redis-channel: %v", err)
		}
		msg, ok := raw.(*redis.Message)
		if !ok {
			continue
		}

		var receivedRedisMessageEnvelope struct {
			Envelope struct {
				Name string `json:"name"`
			} `json:"envelope"`
		}

		err = json.Unmarshal([]byte(msg.Payload), &receivedRedisMessageEnvelope)
		if err != nil {
			continue
		}

		// Skip parsing unnecessary messages
		if !slices.Contains(allowedMessages, receivedRedisMessageEnvelope.Envelope.Name) {
			continue
		}

		log.Debugf("Received Redis Message: %s\n", receivedRedisMessageEnvelope.Envelope.Name)

		var receivedMessage common.RedisMessage

		if err := json.Unmarshal([]byte(msg.Payload), &receivedMessage); err != nil {
			continue
		}

		messageName := receivedRedisMessageEnvelope.Envelope.Name

		// Lock changes are no longer pushed into the sessions; the stream replays read them from the
		// per-meeting state. Updated here, synchronously and in publish order, before any handler
		// goroutine is started, so the latest message carrying a lock always wins.
		streamingserver.RecordMeetingLocks(messageName, receivedMessage)

		// In publish order too: each message about a stroke builds on the ones before it.
		streamingserver.RecordStrokes(messageName, receivedMessage)

		if messageName == "ForceUserGraphqlReconnectionSysMsg" {
			sessionTokenToInvalidate := receivedMessage.Core.Body["sessionToken"]
			reason := receivedMessage.Core.Body["reason"]
			log.Infof("Received reconnection request for sessionToken %v (%v)", sessionTokenToInvalidate, reason)

			go InvalidateSessionTokenHasuraConnections(sessionTokenToInvalidate.(string), fmt.Sprintf("%v", reason))
		}

		if messageName == "ForceUserGraphqlDisconnectionSysMsg" {
			sessionTokenToInvalidate := receivedMessage.Core.Body["sessionToken"]
			reason := receivedMessage.Core.Body["reason"]
			reasonMsgId := receivedMessage.Core.Body["reasonMessageId"]
			log.Infof("Received disconnection request for sessionToken %v (%s - %s)", sessionTokenToInvalidate, reasonMsgId, reason)

			// Not being used yet
			go InvalidateSessionTokenBrowserConnections(sessionTokenToInvalidate.(string), reasonMsgId.(string), reason.(string))
		}

		// Clear cursor position history on SetCurrentPage or ModifyWhiteboardAccess
		if messageName == "SetCurrentPageEvtMsg" || messageName == "ModifyWhiteboardAccessEvtMsg" {
			log.Debugf("Removing cursor positions for meeting: %s", receivedMessage.Core.Header.MeetingId)
			go streamingserver.RemoveMeetingCursorsCache(receivedMessage.Core.Header.MeetingId)
		}
		if messageName == "MeetingEndedEvtMsg" {
			log.Debugf("Removing cursor positions for meeting: %s", receivedMessage.Core.Body["meetingId"].(string))
			go streamingserver.RemoveMeetingCursorsCache(receivedMessage.Core.Body["meetingId"].(string))
			go streamingserver.RemoveMeetingUserVoiceStatesCache(receivedMessage.Core.Body["meetingId"].(string))
			go common.RemoveMeetingHasuraMessageCache(receivedMessage.Core.Body["meetingId"].(string))
			go common.RemoveMeetingPatchedMessageCache(receivedMessage.Core.Body["meetingId"].(string))
			go common.RemoveMeetingStreamCursorValueCache(receivedMessage.Core.Body["meetingId"].(string))
			streamingserver.RemoveMeetingLockSettings(receivedMessage.Core.Body["meetingId"].(string))
		}
		if messageName == "UserLeftMeetingEvtMsg" {
			log.Debugf("Removing cursor positions for meeting: %s, user: %s", receivedMessage.Core.Header.MeetingId, receivedMessage.Core.Header.UserId)
			go streamingserver.RemoveUserCursorsCache(receivedMessage.Core.Header.MeetingId, receivedMessage.Core.Header.UserId)
			// The voice state row is normally cleared by the user's own voice events; a user who
			// leaves the meeting must not stay in the replay cache if that event never arrives.
			go streamingserver.RemoveUserUserVoiceStatesCache(receivedMessage.Core.Header.MeetingId, receivedMessage.Core.Header.UserId)
		}

		if messageName == "SendCursorPositionEvtMsg" {
			go streamingserver.HandleSendCursorPositionEvtMsg(
				receivedMessage,
				BrowserConnectionsMutex,
				BrowserConnections,
			)
		}

		if messageName == "SendWhiteboardStrokeEvtMsg" {
			go streamingserver.HandleSendWhiteboardStrokeEvtMsg(
				receivedMessage,
				BrowserConnectionsMutex,
				BrowserConnections,
			)
		}

		if messageName == "NotifyAllInMeetingEvtMsg" {
			go streamingserver.HandleNotifyAllInMeetingEvtMsg(
				receivedMessage,
				BrowserConnectionsMutex,
				BrowserConnections,
			)
		}

		if messageName == "NotifyUserInMeetingEvtMsg" {
			go streamingserver.HandleNotifyUserInMeetingEvtMsg(
				receivedMessage,
				BrowserConnectionsMutex,
				BrowserConnections,
			)
		}

		if messageName == "NotifyRoleInMeetingEvtMsg" {
			go streamingserver.HandleNotifyRoleInMeetingEvtMsg(
				receivedMessage,
				BrowserConnectionsMutex,
				BrowserConnections,
			)
		}

		if messageName == "GroupChatMessageBroadcastEvtMsg" {
			go streamingserver.HandleGroupChatMessageBroadcastEvtMsg(
				receivedMessage,
				BrowserConnectionsMutex,
				BrowserConnections,
			)
		}

		if messageName == "UserVoiceStateEvtMsg" {
			go streamingserver.HandleUserVoiceStateEvtMsg(
				receivedMessage,
				BrowserConnectionsMutex,
				BrowserConnections,
			)
		}

		// Ping message requires a response with a Pong message
		if messageName == "CheckGraphqlMiddlewareAlivePingSysMsg" &&
			strings.Contains(msg.Payload, common.GetUniqueID()) {
			middlewareUID := receivedMessage.Core.Body["middlewareUID"]
			if middlewareUID == common.GetUniqueID() {
				log.Infof("Received ping message from akka-apps")
				go SendCheckGraphqlMiddlewareAlivePongSysMsg()
			}
		}
	}
}

func getCurrTimeInMs() int64 {
	currentTime := time.Now()
	milliseconds := currentTime.UnixNano() / int64(time.Millisecond)
	return milliseconds
}

func sendBbbCoreMsgToRedis(name string, body map[string]interface{}) {
	channelName := "to-akka-apps-redis-channel"

	message := map[string]interface{}{
		"envelope": map[string]interface{}{
			"name": name,
			"routing": map[string]interface{}{
				"sender": "bbb-graphql-middleware",
			},
			"timestamp": getCurrTimeInMs(),
		},
		"core": map[string]interface{}{
			"header": map[string]interface{}{
				"name": name,
			},
			"body": body,
		},
	}

	messageJSON, err := json.Marshal(message)
	if err != nil {
		log.Tracef("Error while marshaling message to json: %v\n", err)
		return
	}

	err = GetRedisConn().Publish(context.Background(), channelName, messageJSON).Err()
	if err != nil {
		log.Warnf("Error while sending msg to redis channel: %v", err)
		return
	}

	if log.IsLevelEnabled(log.DebugLevel) {
		if bodyAsJson, err := json.Marshal(body); err == nil {
			log.Debugf("Redis message sent %s: %s", name, bodyAsJson)
		}
	}
	log.Tracef("JSON message sent to channel %s:\n%s\n", channelName, string(messageJSON))
}

func SendUserGraphqlReconnectionForcedEvtMsg(sessionToken string) {
	body := map[string]interface{}{
		"middlewareUID": common.GetUniqueID(),
		"sessionToken":  sessionToken,
	}

	sendBbbCoreMsgToRedis("UserGraphqlReconnectionForcedEvtMsg", body)
}

func SendUserGraphqlDisconnectionForcedEvtMsg(sessionToken string) {
	body := map[string]interface{}{
		"middlewareUID": common.GetUniqueID(),
		"sessionToken":  sessionToken,
	}

	sendBbbCoreMsgToRedis("UserGraphqlDisconnectionForcedEvtMsg", body)
}

func SendUserGraphqlConnectionEstablishedSysMsg(
	sessionToken string,
	clientSessionUUID string,
	clientType string,
	clientIsMobile bool,
	browserConnectionId string,
) {
	body := map[string]interface{}{
		"middlewareUID":       common.GetUniqueID(),
		"sessionToken":        sessionToken,
		"clientSessionUUID":   clientSessionUUID,
		"clientType":          clientType,
		"clientIsMobile":      clientIsMobile,
		"browserConnectionId": browserConnectionId,
	}

	sendBbbCoreMsgToRedis("UserGraphqlConnectionEstablishedSysMsg", body)
}

func SendUserGraphqlConnectionClosedSysMsg(sessionToken string, browserConnectionId string) {
	body := map[string]interface{}{
		"middlewareUID":       common.GetUniqueID(),
		"sessionToken":        sessionToken,
		"browserConnectionId": browserConnectionId,
	}

	sendBbbCoreMsgToRedis("UserGraphqlConnectionClosedSysMsg", body)
}

func SendCheckGraphqlMiddlewareAlivePongSysMsg() {
	body := map[string]interface{}{
		"middlewareUID": common.GetUniqueID(),
	}

	sendBbbCoreMsgToRedis("CheckGraphqlMiddlewareAlivePongSysMsg", body)
}
