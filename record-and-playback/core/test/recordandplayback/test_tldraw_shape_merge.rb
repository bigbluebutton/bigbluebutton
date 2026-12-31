# frozen_string_literal: true

require 'minitest/autorun'
require 'json'
require 'nokogiri'
require 'active_support'
require 'active_support/core_ext/hash'

# presentation.rb is a script that starts processing when loaded, so only the methods that
# replay tldraw shapes are taken from it.
class TestTldrawShapeMerge < Minitest::Test
  ROOT = File.expand_path('../../../..', __dir__)
  SCRIPT = File.read("#{ROOT}/record-and-playback/presentation/scripts/publish/presentation.rb")
  %w[
    determine_presentation determine_slide_key clean_arrow_end_or_start_props
    remove_tldraw_shape_key merge_tldraw_shape_data events_parse_tldraw_shape
  ].each { |name| class_eval(SCRIPT[/^def #{name}\b.*?^end$/m]) }

  def setup
    @version_atleast_0_9_0 = @version_atleast_4_1_0 = true
    @svg_shape_id = @svg_shape_unique_id = 1
  end

  # The page as events name it since 4.1; before, it was <pageNumber>0</pageNumber>, with the key '1'.
  def replay(*updates, page: '<whiteboardId>page-id</whiteboardId>', key: 'page-id')
    shapes = {}
    updates.each_with_index do |update, time|
      event = Nokogiri::XML("<event><presentation>p</presentation>#{page}" \
                            '<userId>u</userId><shapeId>shape:x</shapeId><shapeData/></event>').root
      event.at_xpath('shapeData').content = JSON.generate(update)
      events_parse_tldraw_shape(shapes, event, 'p', 'other', time)
    end
    shapes['p'][key].map { |shape| shape[:shape_data] }
  end

  # Written by bigbluebutton-html5 (shapeDiff.test.js), shared with WhiteboardModelSpec.scala.
  def test_update_gives_the_shape_the_client_meant
    default = "#{ROOT}/akka-bbb-apps/src/test/resources/whiteboard-merge-cases.json"
    cases = JSON.parse(File.read(ENV.fetch('MERGE_CASES_FILE', default)))
    assert_operator cases.size, :>, 50
    cases.each do |c|
      assert_equal [c['before'], c['after']], replay(c['before'], c['update'])
      # what akka records: the whole shape and the removed keys
      recorded = c['after'].merge(c['update'].slice('removedKeys'))
      assert_equal [c['before'], c['after']], replay(c['before'], recorded)
    end
  end

  def test_recordings_without_removed_keys_replay_as_before
    shapes = replay({ 'type' => 'geo', 'props' => { 'a' => 1, 'b' => [1, 2] } }, { 'props' => { 'b' => [3] } })
    assert_equal({ 'type' => 'geo', 'props' => { 'a' => 1, 'b' => [3] } }, shapes.last)
  end

  def test_recordings_from_before_page_ids
    @version_atleast_4_1_0 = false
    shapes = replay({ 'type' => 'geo', 'props' => { 'a' => 1 } }, { 'props' => { 'b' => 2 } },
                    page: '<pageNumber>0</pageNumber>', key: '1')
    assert_equal({ 'type' => 'geo', 'props' => { 'a' => 1, 'b' => 2 } }, shapes.last)
  end
end
