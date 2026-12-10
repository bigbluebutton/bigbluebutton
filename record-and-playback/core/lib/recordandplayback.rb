# Set encoding to utf-8
# encoding: UTF-8

#
# BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
#
# Copyright (c) 2012 BigBlueButton Inc. and by respective authors (see below).
#
# This program is free software; you can redistribute it and/or modify it under the
# terms of the GNU Lesser General Public License as published by the Free Software
# Foundation; either version 3.0 of the License, or (at your option) any later
# version.
#
# BigBlueButton is distributed in the hope that it will be useful, but WITHOUT ANY
# WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
# PARTICULAR PURPOSE. See the GNU Lesser General Public License for more details.
#
# You should have received a copy of the GNU Lesser General Public License along
# with BigBlueButton; if not, see <http://www.gnu.org/licenses/>.
#

require_relative 'boot'

require 'recordandplayback/events_archiver'
require 'recordandplayback/generators/events'
require 'recordandplayback/generators/audio'
require 'recordandplayback/generators/video'
require 'recordandplayback/generators/audio_processor'
require 'recordandplayback/generators/presentation'
require 'recordandplayback/generators/captions'
require 'recordandplayback/callback_destination'
require 'recordandplayback/file_uploads'
require 'recordandplayback/learning_dashboard'
require 'open4'
require 'pp'
require 'absolute_time'
require 'logger'
require 'find'
require 'rubygems'
require 'net/http'
require 'journald/logger'
require 'shellwords'
require 'English'

module BigBlueButton
  # Directory of uploaded files in the raw and published recording.
  FILE_UPLOADS_DIR_NAME = 'file-uploads'

  class MissingDirectoryException < RuntimeError
  end

  class FileNotFoundException < RuntimeError
  end

  class ExecutionStatus
    def initialize
      @output = []
      @errors = []
      @detailedStatus = nil
    end

    attr_accessor :output
    attr_accessor :errors
    attr_accessor :detailedStatus

    def success?
      @detailedStatus.success?
    end

    def exited?
      @detailedStatus.exited?
    end

    def exitstatus
      @detailedStatus.exitstatus
    end
  end

  # BigBlueButton logs information about its progress.
  # Replace with your own logger if you desire.
  #
  # @param [Logger] log your own logger
  # @return [Logger] the logger you set
  def self.logger=(log)
    @logger = log
  end

  # Get BigBlueButton logger.
  #
  # @return [Logger]
  def self.logger
    return @logger if @logger

    logger = system_logger('bbb-rap')
    logger.level = Logger::INFO
    @logger = logger
  end

  # Logger for a long-running recording service, tagged with +identifier+.
  #
  # systemd sets JOURNAL_STREAM for every unit whose stdout/stderr goes to the
  # journal, so package installs log to journald. Without a journal (e.g. in a
  # container) a Journald::Logger silently drops every line, so log to a synced
  # stdout instead and let the runtime collect it.
  def self.system_logger(identifier)
    return Journald::Logger.new(identifier) if ENV.key?('JOURNAL_STREAM')

    $stdout.sync = true
    StdoutLogger.new($stdout, progname: identifier)
  end

  # Stdout logger with the journald-specific methods the recording scripts use.
  class StdoutLogger < Logger
    # Like Journald::Logger#tag: with a block the fields apply inside it only,
    # without one they stay.
    def tag(**fields)
      saved = @tags
      @tags = (saved || {}).merge(fields)
      return unless block_given?

      begin
        yield
      ensure
        @tags = saved
      end
    end

    def exception(exc)
      error("#{exc.class}: #{exc.message}\n#{exc.backtrace&.join("\n")}")
    end

    private

    def format_message(severity, time, progname, msg)
      msg = "#{msg} #{@tags.map { |k, v| "#{k}=#{v}" }.join(' ')}" if @tags&.any?
      super
    end
  end

  def self.redis_publisher=(publisher)
    @redis_publisher = publisher
  end

  def self.redis_publisher
    return @redis_publisher
  end

  def self.execute(command, fail_on_error = true)
    BigBlueButton.logger.info("Executing: #{command.respond_to?(:to_ary) ? Shellwords.join(command) : command}")
    IO.popen(command, err: %i[child out]) do |io|
      io.each_line do |line|
        BigBlueButton.logger.info(line.chomp)
      end
    end
    status = $CHILD_STATUS

    BigBlueButton.logger.info("Success?: #{status.success?}")
    BigBlueButton.logger.info("Process exited? #{status.exited?}")
    BigBlueButton.logger.info("Exit status: #{status.exitstatus}")
    raise 'Execution failed' if status.success? == false && fail_on_error

    status
  end

  def self.exec_ret(*command)
    execute(command, false).exitstatus
  end

  def self.exec_redirect_ret(outio, *command)
    BigBlueButton.logger.info "Executing: #{Shellwords.join(command)}"
    BigBlueButton.logger.info "Sending output to #{outio}"
    IO.pipe do |r, w|
      pid = spawn(*command, :out => outio, :err => w)
      w.close
      r.each_line do |line|
        BigBlueButton.logger.info line.chomp
      end
      Process.waitpid(pid)
      BigBlueButton.logger.info "Exit status: #{$?.exitstatus}"
      return $?.exitstatus
    end
  end

  def self.hash_to_str(hash)
    return PP.pp(hash, "")
  end

  def self.monotonic_clock()
    return (AbsoluteTime.now * 1000).to_i
  end

  def self.download(url, output)
    BigBlueButton.logger.info "Downloading #{url} to #{output}"

    uri = URI.parse(url)
    if uri.scheme.nil?
      url = "file://" + url
      uri = URI.parse(url)
    end

    Net::HTTP.start(uri.host, uri.port) do |http|
      request = Net::HTTP::Get.new uri.request_uri
      http.request request do |response|
        raise "File not available: #{response.code} #{response.message}" unless response.is_a? Net::HTTPSuccess

        open output, 'w' do |io|
          response.read_body do |chunk|
            io.write chunk
          end
        end
      end
    end
  end

  def self.try_download(url, output)
    begin
      self.download(url, output)
    rescue Exception => e
      BigBlueButton.logger.error "Failed to download file: #{e.to_s}"
      FileUtils.rm_f output
    end
  end

  def self.get_dir_size(dir_name)
    size = 0
    if FileTest.directory?(dir_name)
      Find.find(dir_name) {|f| size += File.size(f)}
    end
    size.to_s
  end

  def self.add_tag_to_xml(xml_filename, parent_xpath, tag, content)
    if File.exist? xml_filename
      doc = Nokogiri::XML(File.read(xml_filename)) {|x| x.noblanks}

      node = doc.at_xpath("#{parent_xpath}/#{tag}")
      node.remove if not node.nil?

      node = Nokogiri::XML::Node.new tag, doc
      node.content = content

      doc.at(parent_xpath) << node

      File.write(xml_filename, doc.to_xml(:indent => 2))
    end
  end

  def self.add_raw_size_to_metadata(dir_name, raw_dir_name)
    size = BigBlueButton.get_dir_size(raw_dir_name)
    BigBlueButton.add_tag_to_xml("#{dir_name}/metadata.xml", "//recording", "raw_size", size)
  end

  def self.add_playback_size_to_metadata(dir_name)
    size = BigBlueButton.get_dir_size(dir_name)
    BigBlueButton.add_tag_to_xml("#{dir_name}/metadata.xml", "//recording/playback", "size", size)
  end

  def self.add_download_size_to_metadata(dir_name)
    size = BigBlueButton.get_dir_size(dir_name)
    BigBlueButton.add_tag_to_xml("#{dir_name}/metadata.xml", "//recording/download", "size", size)
  end

  def self.record_id_to_timestamp(r)
    r.split("-")[1].to_i / 1000
  end

  def self.done_to_timestamp(r)
    BigBlueButton.record_id_to_timestamp(File.basename(r, ".done"))
  end

  def self.rap_core_path
    File.expand_path('../../', __FILE__)
  end

  def self.rap_scripts_path
    File.join(BigBlueButton.rap_core_path, 'scripts')
  end

  def self.read_props
    return @props if @props

    filepathRecOverride = "/etc/bigbluebutton/recording/recording.yml"
    hasOverride = File.file?(filepathRecOverride)
    
    filepath = File.join(BigBlueButton.rap_scripts_path, 'bigbluebutton.yml')
    @props = BigBlueButton.load_yaml(filepath)
    if (hasOverride)
      recOverrideProps = BigBlueButton.load_yaml(filepathRecOverride, fallback: {})
      @props = @props.merge(recOverrideProps)
    end
    # Environment variables win over both files
    @props['redis_host'] = ENV['REDIS_HOST'] if env_set?('REDIS_HOST')
    @props['redis_port'] = env_port('REDIS_PORT', @props['redis_port']) if env_set?('REDIS_PORT')
    @props['redis_password'] = ENV['REDIS_PASSWORD'] if env_set?('REDIS_PASSWORD')
    @props['playback_host'] = ENV['PLAYBACK_HOST'] if env_set?('PLAYBACK_HOST')
    @props['bn_notes_endpoint'] = ENV['BN_NOTES_ENDPOINT'] if env_set?('BN_NOTES_ENDPOINT')
    @props['file_upload_endpoint'] = ENV['FILE_UPLOAD_ENDPOINT'] if env_set?('FILE_UPLOAD_ENDPOINT')
    @props
  end

  # The Redis of the resque queues: redis_workers_* if set, else redis_*. redis_workers_password
  # is used whenever it is set; the password of the main Redis is not sent to a queue on another
  # host (redis_workers_host), which then gets no password.
  def self.resque_redis(props = BigBlueButton.read_props)
    require 'redis'
    password = props['redis_workers_password'] || (props['redis_workers_host'] ? nil : props['redis_password'])
    Redis.new(host: props['redis_workers_host'] || props['redis_host'],
              port: props['redis_workers_port'] || props['redis_port'],
              password: password)
  end

  def self.env_set?(name)
    !ENV.fetch(name, '').empty?
  end

  # The port in variable name, or fallback when it is not a number. Kubernetes sets
  # REDIS_PORT=tcp://<address>:6379 for a Service named redis.
  def self.env_port(name, fallback)
    Integer(ENV[name], 10)
  rescue ArgumentError
    BigBlueButton.logger.warn("#{name}=#{ENV[name]} is not a port number, using #{fallback}")
    fallback
  end

  # Reads a Java .properties file into a Hash with symbol keys.
  #
  # java_properties reads the file as UTF-8 and runs regexps over it, so a file
  # in the .properties spec encoding (ISO-8859-1) aborts with "invalid byte
  # sequence in UTF-8". Fall back to that encoding instead of failing.
  def self.read_java_props(filepath)
    require 'java_properties'

    text = File.binread(filepath).force_encoding(Encoding::UTF_8)
    unless text.valid_encoding?
      BigBlueButton.logger.warn("#{filepath} is not valid UTF-8, reading it as ISO-8859-1")
      text = text.force_encoding(Encoding::ISO_8859_1).encode(Encoding::UTF_8)
    end

    JavaProperties::Parser.parse(text)
  end

  # bbb-web's defaults, then the admin's overrides, as bbb-web reads them.
  BBB_WEB_PROPERTIES = [
    '/usr/share/bbb-web/WEB-INF/classes/bigbluebutton.properties',
    '/etc/bigbluebutton/bbb-web.properties',
  ].freeze

  def self.read_bbb_web_props(paths = BBB_WEB_PROPERTIES)
    props = {}
    paths.each { |path| props.merge!(BigBlueButton.read_java_props(path)) if File.file?(path) }
    props
  end

  # The API's shared secret, which signs the callbacks. SHARED_SECRET wins over
  # bbb-web's properties.
  def self.shared_secret
    return ENV['SHARED_SECRET'] if env_set?('SHARED_SECRET')

    BigBlueButton.read_bbb_web_props[:securitySalt]
  end

  def self.create_redis_publisher
    props = BigBlueButton.read_props
    redis_host = props['redis_host']
    redis_port = props['redis_port']
    redis_password = props['redis_password']
    BigBlueButton.redis_publisher = BigBlueButton::RedisWrapper.new(redis_host, redis_port, redis_password)
  end
end
