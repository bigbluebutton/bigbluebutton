package org.bigbluebutton.core.models

import org.scalatest.flatspec.AnyFlatSpec

// Extends AnyFlatSpec directly; see PresentationPodsAppSpec for why the shared UnitSpec is not used.
class UploadTokenRateLimiterSpec extends AnyFlatSpec {

  private val windowMs = 60000L

  behavior of "UploadTokenRateLimiter.allow"

  it should "admit up to maxRequests within the window and refuse the next" in {
    val limiter = new UploadTokenRateLimiter
    assert(limiter.allow("u1", 0L, 2, windowMs))
    assert(limiter.allow("u1", 1L, 2, windowMs))
    assert(!limiter.allow("u1", 2L, 2, windowMs))
  }

  it should "admit again once earlier requests leave the window" in {
    val limiter = new UploadTokenRateLimiter
    assert(limiter.allow("u1", 0L, 1, windowMs))
    assert(!limiter.allow("u1", windowMs - 1, 1, windowMs))
    assert(limiter.allow("u1", windowMs, 1, windowMs))
  }

  it should "always admit when the limit is disabled" in {
    val limiter = new UploadTokenRateLimiter
    (0 until 100).foreach(i => assert(limiter.allow("u1", i.toLong, 0, windowMs)))
  }

  behavior of "UploadTokenRateLimiter.allowRateLimitRow"

  it should "allow up to maxRows rows within the window and refuse the next" in {
    val limiter = new UploadTokenRateLimiter
    assert(limiter.allowRateLimitRow("u1", 0L, 2, windowMs))
    assert(limiter.allowRateLimitRow("u1", 1L, 2, windowMs))
    assert(!limiter.allowRateLimitRow("u1", 2L, 2, windowMs))
  }

  it should "allow rows again once earlier ones leave the window" in {
    val limiter = new UploadTokenRateLimiter
    assert(limiter.allowRateLimitRow("u1", 0L, 1, windowMs))
    assert(!limiter.allowRateLimitRow("u1", windowMs - 1, 1, windowMs))
    assert(limiter.allowRateLimitRow("u1", windowMs, 1, windowMs))
  }

  it should "track users independently" in {
    val limiter = new UploadTokenRateLimiter
    assert(limiter.allowRateLimitRow("u1", 0L, 1, windowMs))
    assert(limiter.allowRateLimitRow("u2", 0L, 1, windowMs))
  }

  behavior of "UploadTokenRateLimiter.recordRejectionRow"

  it should "keep rows up to maxRows and return the oldest beyond it" in {
    val limiter = new UploadTokenRateLimiter
    assert(limiter.recordRejectionRow("u1", "p1", 2) == Vector.empty)
    assert(limiter.recordRejectionRow("u1", "p2", 2) == Vector.empty)
    assert(limiter.recordRejectionRow("u1", "p3", 2) == Vector("p1"))
    assert(limiter.recordRejectionRow("u1", "p4", 2) == Vector("p2"))
  }

  it should "track rows per user" in {
    val limiter = new UploadTokenRateLimiter
    assert(limiter.recordRejectionRow("u1", "p1", 1) == Vector.empty)
    assert(limiter.recordRejectionRow("u2", "p2", 1) == Vector.empty)
    assert(limiter.recordRejectionRow("u1", "p3", 1) == Vector("p1"))
  }

  behavior of "UploadTokenRateLimiter.maxRejectionRows"

  it should "keep every row one window can produce" in {
    val rateLimitRows = UploadTokenRateLimiter.MaxRateLimitRowsPerWindow
    assert(UploadTokenRateLimiter.maxRejectionRows(5, 20) == 5 + rateLimitRows)
    assert(UploadTokenRateLimiter.maxRejectionRows(200, 20) == 200 + rateLimitRows)
  }

  it should "fall back to the default of the caller when the limit is disabled" in {
    val rateLimitRows = UploadTokenRateLimiter.MaxRateLimitRowsPerWindow
    assert(UploadTokenRateLimiter.maxRejectionRows(0, 20) == 20 + rateLimitRows)
    assert(UploadTokenRateLimiter.maxRejectionRows(0, 60) == 60 + rateLimitRows)
  }
}
