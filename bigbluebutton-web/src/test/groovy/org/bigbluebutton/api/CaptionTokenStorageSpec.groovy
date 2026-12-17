package org.bigbluebutton.api

import org.bigbluebutton.common2.redis.RedisStorageService
import spock.lang.Specification

import java.nio.charset.StandardCharsets
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The caption-token storage shares one Redis connection between every request thread.
 * A command sequence that depends on per-connection state (a MULTI/EXEC transaction)
 * interleaves with the other threads' commands on that connection, so issuing and
 * consuming a token must each be a single command. A small in-process Redis stand-in
 * records what the storage service sends.
 */
class CaptionTokenStorageSpec extends Specification {

  RecordingRedis redis
  RedisStorageService storage

  def setup() {
    redis = new RecordingRedis()
    storage = new RedisStorageService()
    storage.setHost("127.0.0.1")
    storage.setPort(redis.port)
    storage.setPassword("")
    storage.setClientName("CaptionTokenStorageSpec")
    storage.start()
    redis.clear()
  }

  def cleanup() {
    storage.stop()
    redis.close()
  }

  def "issuing a caption token is one command carrying the token's lifetime"() {
    when:
    def token = storage.generateSingleUseCaptionToken("rec-1", "subtitles_en.vtt", 3600L)

    then:
    token
    redis.commandNames() == ["EVAL"]
    redis.commands[0].contains("captions:" + token + ":singleusetoken".toString())
    redis.commands[0].contains("3600")
  }

  def "tokens issued concurrently for the same track are all different"() {
    given:
    int threads = 32
    def start = new java.util.concurrent.CyclicBarrier(threads)
    def tokens = new CopyOnWriteArrayList<String>()

    when:
    (1..threads).collect {
      Thread.start {
        start.await()
        tokens << storage.generateSingleUseCaptionToken("rec-1", "subtitles_en.vtt", 3600L)
      }
    }*.join()

    then:
    tokens.size() == threads
    tokens.toSet().size() == threads
    tokens.every { it ==~ /[0-9a-f]{40}/ }
  }

  def "consuming a caption token is one command"() {
    given:
    redis.evalReply = 1

    when:
    def valid = storage.validateSingleUseCaptionToken("tok", "rec-1", "subtitles_en.vtt")

    then:
    valid
    redis.commandNames() == ["EVAL"]
    redis.commands[0].containsAll(["captions:tok:singleusetoken", "rec-1", "subtitles_en.vtt"])
  }

  def "a token the server does not accept is rejected"() {
    given:
    redis.evalReply = 0

    expect:
    !storage.validateSingleUseCaptionToken("tok", "rec-1", "subtitles_en.vtt")
  }

  def "no command of the token path depends on per-connection state"() {
    given:
    redis.evalReply = 1

    when:
    storage.generateSingleUseCaptionToken("rec-1", "subtitles_en.vtt", 3600L)
    storage.validateSingleUseCaptionToken("tok", "rec-1", "subtitles_en.vtt")

    then:
    redis.commandNames().intersect(["MULTI", "EXEC", "DISCARD", "WATCH", "UNWATCH"]).isEmpty()
  }

  /**
   * Speaks enough RESP2 for the Lettuce client: refuses HELLO (so the client uses RESP2),
   * acknowledges connection set-up, queues commands between MULTI and EXEC, and answers
   * EVAL with {@code evalReply}. Records every command sent after {@link #clear()}.
   */
  static class RecordingRedis implements Closeable {
    final ServerSocket server = new ServerSocket(0, 50, InetAddress.getLoopbackAddress())
    final List<List<String>> commands = new CopyOnWriteArrayList<>()
    volatile long evalReply = 1
    private volatile boolean recording = false

    RecordingRedis() {
      Thread.startDaemon("recording-redis") {
        while (!server.closed) {
          Socket s
          try { s = server.accept() } catch (IOException ignored) { return }
          Thread.startDaemon("recording-redis-conn") { serve(s) }
        }
      }
    }

    int getPort() { server.localPort }

    void clear() { commands.clear(); recording = true }

    List<String> commandNames() { commands.collect { it[0].toUpperCase() } }

    void close() { server.close() }

    private void serve(Socket s) {
      def input = new BufferedInputStream(s.inputStream)
      def out = s.outputStream
      List<List<String>> queued = null
      try {
        while (true) {
          List<String> cmd = readCommand(input)
          if (cmd == null) return
          String name = cmd[0].toUpperCase()
          boolean setup = name in ["HELLO", "CLIENT", "AUTH", "SELECT", "PING"]
          if (recording && !setup) commands << cmd
          String reply
          if (name == "HELLO") {
            reply = "-ERR unknown command 'HELLO'\r\n"
          } else if (name == "MULTI") {
            queued = []
            reply = "+OK\r\n"
          } else if (name == "EXEC") {
            def replies = (queued ?: []).collect { answer(it) }
            queued = null
            reply = "*${replies.size()}\r\n" + replies.join("")
          } else if (name == "DISCARD") {
            queued = null
            reply = "+OK\r\n"
          } else if (queued != null && !setup) {
            queued << cmd
            reply = "+QUEUED\r\n"
          } else {
            reply = answer(cmd)
          }
          out.write(reply.getBytes(StandardCharsets.UTF_8))
          out.flush()
        }
      } catch (IOException ignored) {
      } finally {
        s.close()
      }
    }

    private String answer(List<String> cmd) {
      switch (cmd[0].toUpperCase()) {
        case "EVAL": return ":${evalReply}\r\n"
        case "PING": return "+PONG\r\n"
        case "EXISTS": return ":1\r\n"
        case "EXPIRE": return ":1\r\n"
        case "DEL": return ":1\r\n"
        case "HGETALL": return bulkArray(["recordId", "rec-1", "caption", "subtitles_en.vtt"])
        default: return "+OK\r\n"
      }
    }

    private static String bulkArray(List<String> items) {
      "*${items.size()}\r\n" + items.collect { '$' + it.length() + "\r\n" + it + "\r\n" }.join("")
    }

    private static List<String> readCommand(InputStream input) {
      String header = readLine(input)
      if (header == null) return null
      if (!header.startsWith("*")) return [header]
      int n = header.substring(1) as int
      (1..n).collect {
        int len = readLine(input).substring(1) as int
        byte[] buf = input.readNBytes(len + 2)
        new String(buf, 0, len, StandardCharsets.UTF_8)
      }
    }

    private static String readLine(InputStream input) {
      def sb = new StringBuilder()
      int c
      while ((c = input.read()) != -1) {
        if (c == '\r') { input.read(); return sb.toString() }
        sb.append((char) c)
      }
      sb.length() ? sb.toString() : null
    }
  }
}
