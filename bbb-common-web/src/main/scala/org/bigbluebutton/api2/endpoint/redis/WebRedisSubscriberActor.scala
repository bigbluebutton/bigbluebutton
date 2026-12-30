package org.bigbluebutton.api2.endpoint.redis

import org.bigbluebutton.common2.bus._
import org.bigbluebutton.common2.redis.{ RedisConfig, RedisSubscriberProvider }
import org.apache.pekko.actor.ActorSystem
import org.apache.pekko.actor.Props

import io.lettuce.core.pubsub.RedisPubSubAdapter

object WebRedisSubscriberActor {

  def props(
      system:              ActorSystem,
      jsonMsgBus:          JsonMsgFromAkkaAppsBus,
      incomingJsonMsgBus:  IncomingJsonMessageBus,
      redisConfig:         RedisConfig,
      channelsToSubscribe: Seq[String],
      forwardMsgToChannel: String
  ): Props =
    Props(
      classOf[WebRedisSubscriberActor],
      system,
      jsonMsgBus,
      incomingJsonMsgBus,
      redisConfig,
      channelsToSubscribe,
      forwardMsgToChannel
    ).withDispatcher("pekko.redis-subscriber-worker-dispatcher")
}

class WebRedisSubscriberActor(
    system:              ActorSystem,
    jsonMsgBus:          JsonMsgFromAkkaAppsBus,
    incomingJsonMsgBus:  IncomingJsonMessageBus, // Not used. Just to satisfy RedisSubscriberProvider (ralam april 4, 2019)
    redisConfig:         RedisConfig,
    channelsToSubscribe: Seq[String],
    forwardMsgToChannel: String
) extends RedisSubscriberProvider(
  system,
  "BbbWebSub",
  channelsToSubscribe,
  Nil,
  incomingJsonMsgBus, // Not used. Just to satisfy RedisSubscriberProvider (ralam april 4, 2019)
  redisConfig
) {

  override def addListener(forwardMsgToChannel: String) {
    connection.addListener(new RedisPubSubAdapter[String, String] {
      override def message(channel: String, message: String): Unit = {
        if (channelsToSubscribe.contains(channel)) {
          val receivedJsonMessage = new JsonMsgFromAkkaApps(channel, message)
          jsonMsgBus.publish(JsonMsgFromAkkaAppsEvent(forwardMsgToChannel, receivedJsonMessage))
        }
      }
      override def subscribed(channel: String, count: Long): Unit = { log.info("Subscribed to pattern {}", channel) }
      override def unsubscribed(channel: String, count: Long): Unit = { log.info("Unsubscribed from channel {}", channel) }
    })
  }

  addListener(forwardMsgToChannel)
  subscribe()
}
