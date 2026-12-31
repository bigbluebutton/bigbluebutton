# frozen_string_literal: true

require 'fileutils'
require 'cgi'
require 'net/http'
require 'uri'

module BigBlueButton
  # Finds and preserves uploaded files referenced by recorded events.
  module FileUploads
    UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
    FILE_NAME_REGEX = /\A#{UUID_PATTERN}\.[a-z0-9]{2,5}\z/.freeze
    # Same shape as FileUploadUrl.scala (akka-bbb-apps) and FILE_UPLOAD_URL_PATTERN in bigbluebutton-html5;
    # change them together. The nginx route is deliberately looser: it only routes.
    URL_REGEX = %r{/bigbluebutton/fileUpload/(?<meeting_id>[A-Za-z0-9-]+)/(?<name>#{UUID_PATTERN}\.[a-z0-9]{2,5})}.freeze
    IMAGE_EXTENSIONS = %w[png jpg jpeg gif webp].freeze
    # Seconds; bigbluebutton.yml overrides them with file_upload_open_timeout and file_upload_read_timeout.
    DEFAULT_OPEN_TIMEOUT = 5
    DEFAULT_READ_TIMEOUT = 30

    def self.cited_names(text, meeting_id)
      text.to_s.to_enum(:scan, URL_REGEX).filter_map do
        match = Regexp.last_match
        match[:name] if match[:meeting_id] == meeting_id
      end.uniq
    end

    # Downloads the cited files that are not in to_dir yet and returns the names that are there
    # afterwards. A file that is already present is kept, so a recording with break segments
    # does not download the same files again for every segment.
    def self.download_cited(endpoint, meeting_id, names, to_dir, open_timeout: DEFAULT_OPEN_TIMEOUT,
                            read_timeout: DEFAULT_READ_TIMEOUT)
      names.filter_map do |name|
        next unless FILE_NAME_REGEX.match?(name)
        next name if File.file?(File.join(to_dir, name))

        begin
          download_one(endpoint, meeting_id, name, to_dir, open_timeout, read_timeout)
        rescue StandardError => e
          BigBlueButton.logger.warn("Failed to download cited file upload #{name} for meeting #{meeting_id}: #{e}")
          nil
        end
      end
    end

    def self.published_path(src, prefix)
      match = /\A#{URL_REGEX}\z/.match(src.to_s)
      match && "#{prefix}#{match[:name]}"
    end

    # available: the file names that were copied next to the playback; an attachment that is not
    # among them is shown as its display name instead of a broken image or link. nil = all.
    def self.chat_attachment_html(attachment, prefix, available = nil)
      path = published_path(attachment['url'], prefix)
      return if path.nil?

      name = CGI.escapeHTML(attachment['name'].to_s)
      return name unless available.nil? || available.include?(File.basename(path))

      escaped_path = CGI.escapeHTML(path)
      extension = File.extname(path).delete_prefix('.')
      if IMAGE_EXTENSIONS.include?(extension)
        %(<img src="#{escaped_path}" alt="#{name}" />)
      else
        %(<a href="#{escaped_path}" download="#{name}" target="_blank" rel="noopener">#{name}</a>)
      end
    end

    def self.chat_message_html(attachments, message, prefix, available = nil)
      parts = attachments.filter_map { |attachment| chat_attachment_html(attachment, prefix, available) }
      parts << message unless message.to_s.empty?
      parts.join('<br />')
    end

    def self.copy_referenced(from_dir, to_dir, names)
      names.uniq.filter_map do |name|
        next unless FILE_NAME_REGEX.match?(name)

        source = File.join(from_dir, name)
        unless File.file?(source)
          BigBlueButton.logger.warn("Referenced file upload is missing: #{source}")
          next
        end

        FileUtils.mkdir_p(to_dir)
        FileUtils.cp(source, File.join(to_dir, name))
        name
      end
    end

    def self.download_one(endpoint, meeting_id, name, to_dir, open_timeout, read_timeout)
      uri = URI.parse("#{endpoint.to_s.sub(%r{/$}, '')}/#{meeting_id}/#{name}")
      response = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == 'https',
                                                     open_timeout: open_timeout, read_timeout: read_timeout) do |http|
        http.request(Net::HTTP::Get.new(uri))
      end
      raise "HTTP #{response.code} #{response.message}" unless response.is_a?(Net::HTTPSuccess)

      FileUtils.mkdir_p(to_dir)
      write_whole(File.join(to_dir, name), response.body)
      BigBlueButton.logger.info("Downloaded cited file upload #{name} for meeting #{meeting_id}")
      name
    end

    # Writes to a name FILE_NAME_REGEX does not match, then renames, so that a file under its final
    # name is always complete: download_cited and the archive treat any file that is there as archived.
    def self.write_whole(path, content)
      temporary = "#{path}.tmp"
      File.binwrite(temporary, content)
      File.rename(temporary, path)
    ensure
      FileUtils.rm_f(temporary) if temporary
    end

    private_class_method :download_one, :write_whole
  end
end
