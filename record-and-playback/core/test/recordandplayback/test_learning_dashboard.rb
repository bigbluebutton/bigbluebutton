# frozen_string_literal: true

require 'minitest/autorun'
require 'digest'
require 'fileutils'
require 'tmpdir'

require 'recordandplayback/learning_dashboard'

# The archive step has to pick the dashboard data of the session being
# archived, even when other sessions of the same external meeting ID still
# have data on disk.
class TestLearningDashboard < Minitest::Test
  # Internal meeting IDs are sha1(externalMeetingId)-<createTime>, so every
  # session of one external meeting ID shares the part before the dash.
  BASE_ID = Digest::SHA1.hexdigest('reused-room')
  OLDER_SESSION = "#{BASE_ID}-1764000000000"
  NEWER_SESSION = "#{BASE_ID}-1764000600000"

  def setup
    @data_dir = Dir.mktmpdir('learning-dashboard')
  end

  def teardown
    FileUtils.rm_rf(@data_dir)
  end

  # Lays the file out the way bbb-web writes it: <meetingId>/<accessToken>/.
  def write_data(meeting_id, access_token)
    dir = File.join(@data_dir, meeting_id, access_token)
    FileUtils.mkdir_p(dir)
    path = File.join(dir, 'learning_dashboard_data.json')
    File.write(path, %({"intId":"#{meeting_id}"}))
    path
  end

  def data_file(meeting_id)
    BigBlueButton::LearningDashboard.data_file(meeting_id, @data_dir)
  end

  def test_picks_the_session_being_archived_among_sessions_of_the_same_external_id
    older = write_data(OLDER_SESSION, 'token-older')
    newer = write_data(NEWER_SESSION, 'token-newer')

    assert_equal newer, data_file(NEWER_SESSION)
    assert_equal older, data_file(OLDER_SESSION)
  end

  def test_returns_nil_when_there_is_no_dashboard_data
    assert_nil data_file(NEWER_SESSION)
  end

  def test_data_of_an_older_session_is_not_used_for_a_session_without_data
    write_data(OLDER_SESSION, 'token-older')

    assert_nil data_file(NEWER_SESSION)
  end
end
