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
    URL_REGEX = %r{/bigbluebutton/fileUpload/(?<meeting_id>[A-Za-z0-9-]+)/(?<name>#{UUID_PATTERN}\.[a-z0-9]{2,5})}.freeze
    IMAGE_EXTENSIONS = %w[png jpg jpeg gif webp].freeze

    def self.cited_names(text, meeting_id)
      text.to_s.to_enum(:scan, URL_REGEX).filter_map do
        match = Regexp.last_match
        match[:name] if match[:meeting_id] == meeting_id
      end.uniq
    end

    def self.download_cited(endpoint, meeting_id, names, to_dir)
      names.filter_map do |name|
        next unless FILE_NAME_REGEX.match?(name)

        begin
          download_one(endpoint, meeting_id, name, to_dir)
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

    def self.chat_attachment_html(attachment, prefix)
      path = published_path(attachment['url'], prefix)
      return if path.nil?

      name = CGI.escapeHTML(attachment['name'].to_s)
      escaped_path = CGI.escapeHTML(path)
      extension = File.extname(path).delete_prefix('.')
      if IMAGE_EXTENSIONS.include?(extension)
        %(<img src="#{escaped_path}" alt="#{name}" />)
      else
        %(<a href="#{escaped_path}" download="#{name}" target="_blank" rel="noopener">#{name}</a>)
      end
    end

    def self.chat_message_html(attachments, message, prefix)
      parts = attachments.filter_map { |attachment| chat_attachment_html(attachment, prefix) }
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

    def self.tldraw_image_names(tldraw_pages, recording_end = nil)
      tldraw_pages.values.flat_map do |page|
        next [] unless page.is_a?(Hash)

        page.fetch(:shapes, []).filter_map do |entry|
          next if recording_end && entry[:timestamp] >= recording_end
          next unless entry[:undo] == -1 || entry[:undo] > [entry[:timestamp], page.fetch(:timestamp, 0)].max

          shape = entry[:shape_data]
          next unless shape&.dig('type') == 'image'

          name = File.basename(shape.dig('meta', 'bbbImageSrc').to_s)
          name if FILE_NAME_REGEX.match?(name)
        end
      end.uniq
    end

    def self.download_one(endpoint, meeting_id, name, to_dir)
      uri = URI.parse("#{endpoint.to_s.sub(%r{/$}, '')}/#{meeting_id}/#{name}")
      response = Net::HTTP.get_response(uri)
      raise "HTTP #{response.code} #{response.message}" unless response.is_a?(Net::HTTPSuccess)

      FileUtils.mkdir_p(to_dir)
      File.binwrite(File.join(to_dir, name), response.body)
      BigBlueButton.logger.info("Downloaded cited file upload #{name} for meeting #{meeting_id}")
      name
    end
    private_class_method :download_one

    def self.publish_image_shape(shape, prefix)
      published = Marshal.load(Marshal.dump(shape))
      return published unless published['type'] == 'image'

      source = published.dig('meta', 'bbbImageSrc')
      rewritten = published_path(source, prefix)
      published['meta']['bbbImageSrc'] = rewritten if rewritten
      published
    end
  end
end
