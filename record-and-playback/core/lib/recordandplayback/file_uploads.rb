# frozen_string_literal: true

require 'fileutils'
require 'net/http'
require 'uri'

module BigBlueButton
  # Finds and preserves uploaded files referenced by recorded events.
  module FileUploads
    UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
    FILE_NAME_REGEX = /\A#{UUID_PATTERN}\.[a-z0-9]{2,5}\z/.freeze
    URL_REGEX = %r{/bigbluebutton/fileUpload/(?<meeting_id>[A-Za-z0-9-]+)/(?<name>#{UUID_PATTERN}\.[a-z0-9]{2,5})}.freeze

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
  end
end
