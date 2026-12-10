# frozen_string_literal: true

require 'minitest/autorun'
require 'fileutils'
require 'open3'
require 'tmpdir'

# The WebVTT cues gen_webvtt makes from the live captions of a recording. The fixture has
# a long text that arrived in one update (5 lines starting at the same time), speech 9 s
# after it, and another long text at the end of the recording with nothing after it.
class TestGenWebvtt < Minitest::Test
  CORE = File.expand_path('../../..', __dir__)
  FIXTURE = File.join(CORE, 'test', 'gen_webvtt', 'fixtures', 'legacy-simultaneous-lines')
  MIN_DISPLAY_MS = 1000

  def setup
    @dir = Dir.mktmpdir('webvtt')
    output, status = Open3.capture2e('python3', File.join(CORE, 'scripts', 'utils', 'gen_webvtt'),
                                     '-i', FIXTURE, '-o', @dir)
    assert(status.success?, "gen_webvtt failed:\n#{output}")
    @cues = parse_cues(File.read(File.join(@dir, 'caption_en-US.vtt')))
  end

  def teardown
    FileUtils.rm_rf(@dir)
  end

  def parse_cues(vtt)
    vtt.split("\n\n").filter_map do |block|
      match = block.match(/^(\d+):(\d+):(\d+)\.(\d+) --> (\d+):(\d+):(\d+)\.(\d+)\n(.*)\z/m)
      next unless match

      start = ((match[1].to_i * 60 + match[2].to_i) * 60 + match[3].to_i) * 1000 + match[4].to_i
      finish = ((match[5].to_i * 60 + match[6].to_i) * 60 + match[7].to_i) * 1000 + match[8].to_i
      { start: start, end: finish, text: match[9].strip }
    end
  end

  def cue_with(text)
    @cues.find { |cue| cue[:text].gsub("\n", ' ').include?(text) } or flunk("no cue with '#{text}'")
  end

  def test_no_cue_is_cut_to_nothing
    assert_operator(@cues.length, :>, 5)
    @cues.each do |cue|
      assert_operator(cue[:end] - cue[:start], :>=, MIN_DISPLAY_MS, "cue shown for too short: #{cue}")
    end
  end

  def test_cues_do_not_overlap
    @cues.each_cons(2) do |a, b|
      assert_operator(a[:end], :<=, b[:start], "overlapping cues: #{a} #{b}")
      assert_operator(a[:start], :<, b[:start], "cues start together: #{a} #{b}")
    end
  end

  def test_all_the_text_is_in_a_cue
    words = @cues.map { |cue| cue[:text] }.join(' ').split
    expected = 'today please raise your hand if you have a question we will now start the poll ' \
               'about the new features thank you for joining and let us continue with the next ' \
               'slide captions appear at the bottom of the player and finally we would like to ' \
               'thank everyone who stayed until the end of this long session because your ' \
               'questions made it much better for the whole group'.split
    assert_equal(expected, words)
  end

  def test_text_that_arrived_at_once_is_spread_until_the_next_speech
    # the speech that follows the burst starts 8.9 s after it; the pages of the burst use
    # that time (about 3 s each), they are not squeezed and not held past it. This holds
    # for this fixture, which leaves enough room; tight gaps are a known limitation.
    first_of_burst = cue_with('today please raise')
    last_of_burst = cue_with('continue with the')
    later_speech = cue_with('the bottom of the player')
    assert_operator(last_of_burst[:start] - first_of_burst[:start], :>=, 2 * MIN_DISPLAY_MS)
    assert_operator(last_of_burst[:end], :<=, later_speech[:start])
    assert_operator(last_of_burst[:end] - last_of_burst[:start], :<=, 4 * MIN_DISPLAY_MS)
  end

  # The cues gen_webvtt makes from one of the fixtures of the test.
  def cues_of(fixture_name)
    dir = Dir.mktmpdir('webvtt-fixture')
    fixture = File.join(CORE, 'test', 'gen_webvtt', 'fixtures', fixture_name)
    output, status = Open3.capture2e('python3', File.join(CORE, 'scripts', 'utils', 'gen_webvtt'),
                                     '-i', fixture, '-o', dir)
    assert(status.success?, "gen_webvtt failed:\n#{output}")
    parse_cues(File.read(File.join(dir, 'caption_en-US.vtt')))
  ensure
    FileUtils.rm_rf(dir)
  end

  # A burst with an odd number of lines (3) followed, much later, by another update: the
  # page slice must stay inside the burst, so the later speech keeps its own time.
  def test_speech_after_an_odd_sized_burst_starts_when_it_arrived
    cues = cues_of('legacy-odd-burst-then-speech')
    # the burst arrives at 10 s (3 lines), the later update 60 s after it, at 70 s
    later = cues.find { |cue| cue[:text].include?('speaker starts here') }
    last_of_burst = cues.find { |cue| cue[:text].include?('recording features and how') }
    assert(later && last_of_burst, "cues not found: #{cues}")
    refute_equal(last_of_burst, later)
    assert_equal(70_000, later[:start])
    assert_operator(last_of_burst[:end], :<=, later[:start])
    # the update starts on a line of its own: the boundary is between these two cues
    assert_equal('recording features and how', last_of_burst[:text])
    assert_equal("speaker starts here after a long\npause", later[:text])
  end

  # Same, with the next update only 8 s after the burst: the single line left on the last
  # page would still be on screen at 18 s, but it must not take the speech into its cue.
  def test_speech_shortly_after_an_odd_sized_burst_keeps_its_time
    cues = cues_of('legacy-odd-burst-short-gap')
    later = cues.find { |cue| cue[:text].include?('b b b') }
    last_of_burst = cues.reverse.find { |cue| cue[:text].include?('a a a') }
    assert(later && last_of_burst, "cues not found: #{cues}")
    refute_equal(last_of_burst, later)
    assert_equal(18_000, later[:start])
    assert_equal(1, last_of_burst[:text].lines.length, "last page is not alone: #{last_of_burst}")
    assert_operator(last_of_burst[:start], :<, later[:start])
    assert_operator(last_of_burst[:end], :<=, later[:start])
  end

  # A single line on screen when a burst of 3 lines arrives (the line is 8 s, the burst 10 s):
  # the pages of the burst are the cues. The line before the burst ends where the burst
  # starts and is not merged into its first line, so the pages are [a b] and [c].
  def test_a_line_before_a_burst_is_not_merged_into_its_first_page
    cues = cues_of('legacy-single-line-before-burst')
    earlier = cues.find { |cue| cue[:text].include?('hello there') }
    first_page = cues.find { |cue| cue[:start] == 10_000 }
    last_page = cues.find { |cue| cue[:text].include?('c c c') }
    assert(earlier && first_page && last_page, "cues not found: #{cues}")
    assert_equal(10_000, earlier[:end])
    assert_equal('hello there everyone how are you', earlier[:text])
    assert_equal(['a a a a a a a a a a a a a a a a', 'b b b b b b b b b b b b b b b b'],
                 first_page[:text].lines.map(&:strip))
    assert_equal('c c c c c c c c c c c c c c c c', last_page[:text])
    assert_equal(first_page[:end], last_page[:start])
  end

  def test_text_at_the_end_of_the_recording_is_shown_a_page_at_a_time
    starts = @cues.select { |cue| cue[:start] > 50_000 }.map { |cue| cue[:start] }
    assert_operator(starts.uniq.length, :>=, 3)
  end
end
