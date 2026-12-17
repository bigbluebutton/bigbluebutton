# frozen_string_literal: true

require 'minitest/autorun'
require 'minitest/mock'
require 'logger'
require 'socket'
require 'stringio'
require 'tmpdir'

require 'recordandplayback'

class TestFileUploads < Minitest::Test
  MEETING_ID = 'meeting-123'
  NAME = '0f8fad5b-d9cb-469f-a165-70867728950e.png'
  URL = "/bigbluebutton/fileUpload/#{MEETING_ID}/#{NAME}"

  def setup
    @saved_logger = BigBlueButton.instance_variable_get(:@logger)
    @log = StringIO.new
    BigBlueButton.logger = Logger.new(@log)
  end

  def teardown
    BigBlueButton.instance_variable_set(:@logger, @saved_logger)
  end

  def test_url_regex_accepts_the_contract_shape
    assert full_url_match?(URL)
  end

  def test_url_regex_rejects_invalid_shapes
    invalid = [
      '//host/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950e.png',
      '/\\host/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950e.png',
      "https://example.test#{URL}",
      'data:image/png;base64,abc',
      '/bigbluebutton/fileUpload/../0f8fad5b-d9cb-469f-a165-70867728950e.png',
      '/bigbluebutton/fileUpload/meeting-123/0F8FAD5B-d9cb-469f-a165-70867728950e.png',
      '/bigbluebutton/fileUpload/meeting-123/0g8fad5b-d9cb-469f-a165-70867728950e.png',
      '/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950.png',
      '/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-369f-a165-70867728950e.png',
      '/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950e.p',
      '/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950e.abcdef',
      "#{URL}?download=1",
      "#{URL}#preview",
      "#{URL} ",
      "#{URL}\t",
      "#{URL}\n"
    ]

    invalid.each { |value| refute full_url_match?(value), value }
  end

  def test_cited_names_finds_urls_in_larger_text_and_filters_by_meeting
    other = "/bigbluebutton/fileUpload/other-meeting/#{NAME}"
    accepted = [
      "https://host.example#{URL}?x=1",
      "#{URL}#frag",
      "#{URL} after",
      "#{URL}\"",
      "#{URL}<"
    ]
    text = %({"messages":#{accepted.inspect},"other":"#{other}"})

    assert_equal [NAME], BigBlueButton::FileUploads.cited_names(text, MEETING_ID)
  end

  def test_cited_names_rejects_invalid_names_inside_larger_text
    invalid = [
      '/bigbluebutton/fileUpload/meeting-123/0F8FAD5B-d9cb-469f-a165-70867728950e.png',
      '/bigbluebutton/fileUpload/meeting-123/0g8fad5b-d9cb-469f-a165-70867728950e.png',
      '/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950.png',
      '/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950e.p'
    ]
    text = "before #{invalid.join(' between ')} after"

    assert_empty BigBlueButton::FileUploads.cited_names(text, MEETING_ID)
  end

  def test_published_path_requires_the_whole_source
    assert_equal "/presentation/id/file-uploads/#{NAME}",
                 BigBlueButton::FileUploads.published_path(URL, '/presentation/id/file-uploads/')
    assert_nil BigBlueButton::FileUploads.published_path("before #{URL}", '/presentation/id/file-uploads/')
    assert_nil BigBlueButton::FileUploads.published_path("#{URL}?download=1", '/presentation/id/file-uploads/')
  end

  def test_download_cited_downloads_existing_files_and_warns_for_missing_files
    with_http_server(NAME => 'image bytes') do |endpoint|
      Dir.mktmpdir do |dir|
        destination = File.join(dir, 'file-uploads')
        missing = '1f8fad5b-d9cb-469f-a165-70867728950e.png'

        downloaded = BigBlueButton::FileUploads.download_cited(endpoint, MEETING_ID, [NAME, missing], destination)

        assert_equal [NAME], downloaded
        assert_equal 'image bytes', File.binread(File.join(destination, NAME))
        assert_match(/#{missing}.*#{MEETING_ID}/, @log.string)
      end
    end
  end

  def test_events_example_downloads_only_files_cited_for_the_meeting
    cited = NAME
    uncited = '1f8fad5b-d9cb-469f-a165-70867728950e.png'
    other_meeting = "/bigbluebutton/fileUpload/other-meeting/#{uncited}"
    events = <<~XML
      <recording>
        <event><message>#{URL}</message></event>
        <event><message>#{other_meeting}</message></event>
        <event><message>/bigbluebutton/fileUpload/#{MEETING_ID}/../bad.png</message></event>
      </recording>
    XML

    with_http_server(cited => 'cited bytes', uncited => 'uncited bytes') do |endpoint|
      Dir.mktmpdir do |dir|
        names = BigBlueButton::FileUploads.cited_names(events, MEETING_ID)
        downloaded = BigBlueButton::FileUploads.download_cited(endpoint, MEETING_ID, names, dir)

        assert_equal [cited], downloaded
        assert_equal ['0f8fad5b-d9cb-469f-a165-70867728950e.png'], Dir.children(dir)
        assert_equal 'cited bytes', File.binread(File.join(dir, cited))
      end
    end
  end

  def test_download_cited_does_not_create_an_empty_directory_when_service_is_down
    server = TCPServer.new('127.0.0.1', 0)
    port = server.addr[1]
    server.close

    Dir.mktmpdir do |dir|
      destination = File.join(dir, 'file-uploads')
      result = BigBlueButton::FileUploads.download_cited("http://127.0.0.1:#{port}", MEETING_ID, [NAME], destination)
      assert_empty result
      refute_path_exists destination
      assert_match(/#{MEETING_ID}/, @log.string)
    end
  end

  def test_download_cited_keeps_a_file_that_is_already_present
    with_http_server({}) do |endpoint|
      Dir.mktmpdir do |dir|
        File.binwrite(File.join(dir, NAME), 'archived earlier')

        assert_equal [NAME], BigBlueButton::FileUploads.download_cited(endpoint, MEETING_ID, [NAME], dir)
        assert_equal 'archived earlier', File.binread(File.join(dir, NAME))
        assert_empty @log.string.scan('Downloaded cited file upload')
      end
    end
  end

  def test_download_cited_leaves_nothing_under_the_final_name_when_the_write_fails
    with_http_server(NAME => 'image bytes') do |endpoint|
      Dir.mktmpdir do |dir|
        partial_write = lambda do |path, _content|
          File.write(path, 'image')
          raise Errno::ENOSPC
        end

        result = File.stub(:binwrite, partial_write) do
          BigBlueButton::FileUploads.download_cited(endpoint, MEETING_ID, [NAME], dir)
        end

        assert_empty result
        assert_empty Dir.children(dir)
        assert_match(/Failed to download.*#{NAME}/, @log.string)

        assert_equal [NAME], BigBlueButton::FileUploads.download_cited(endpoint, MEETING_ID, [NAME], dir)
        assert_equal 'image bytes', File.binread(File.join(dir, NAME))
        assert_equal [NAME], Dir.children(dir)
      end
    end
  end

  def test_download_cited_gives_up_on_a_service_that_does_not_answer
    server = TCPServer.new('127.0.0.1', 0)
    Dir.mktmpdir do |dir|
      started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      result = BigBlueButton::FileUploads.download_cited(
        "http://127.0.0.1:#{server.addr[1]}", MEETING_ID, [NAME], dir, open_timeout: 0.2, read_timeout: 0.2
      )

      assert_empty result
      assert_operator Process.clock_gettime(Process::CLOCK_MONOTONIC) - started, :<, 5
      assert_match(/Failed to download/, @log.string)
    end
  ensure
    server&.close
  end

  def test_copy_referenced_copies_only_valid_existing_names
    Dir.mktmpdir do |dir|
      source = File.join(dir, 'source')
      destination = File.join(dir, 'destination')
      FileUtils.mkdir_p(source)
      File.binwrite(File.join(source, NAME), 'image bytes')
      missing = '1f8fad5b-d9cb-469f-a165-70867728950e.pdf'

      copied = BigBlueButton::FileUploads.copy_referenced(source, destination, [NAME, missing, '../bad.pdf'])

      assert_equal [NAME], copied
      assert_equal 'image bytes', File.binread(File.join(destination, NAME))
      assert_match(/#{missing}/, @log.string)
    end
  end

  def test_copy_referenced_does_not_create_an_empty_directory
    Dir.mktmpdir do |dir|
      destination = File.join(dir, 'destination')
      assert_empty BigBlueButton::FileUploads.copy_referenced(dir, destination, ['../bad.pdf'])
      refute_path_exists destination
    end
  end

  private

  def full_url_match?(value)
    /\A#{BigBlueButton::FileUploads::URL_REGEX}\z/.match?(value)
  end

  def with_http_server(files)
    server = TCPServer.new('127.0.0.1', 0)
    thread = Thread.new do
      loop do
        socket = server.accept
        request_line = socket.gets
        line = socket.gets
        line = socket.gets until line == "\r\n"
        name = request_line.split[1].split('/').last
        body = files[name]
        if body
          socket.write("HTTP/1.1 200 OK\r\nContent-Length: #{body.bytesize}\r\nConnection: close\r\n\r\n#{body}")
        else
          socket.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        end
        socket.close
      end
    rescue IOError
      nil
    end

    yield "http://127.0.0.1:#{server.addr[1]}"
  ensure
    server&.close
    thread&.join(1)
  end
end
