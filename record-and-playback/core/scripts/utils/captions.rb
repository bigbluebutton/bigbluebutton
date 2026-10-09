# Set encoding to utf-8
# encoding: UTF-8

#
# BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
#
# Copyright (c) 2019 BigBlueButton Inc. and by respective authors (see below).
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

# For DEVELOPMENT
# Allows us to run the script manually
# require File.expand_path('../../../../core/lib/recordandplayback', __FILE__)

# For PRODUCTION
require File.expand_path('../../../lib/recordandplayback', __FILE__)

require 'rubygems'
require 'optimist'
require 'yaml'
require 'json'

opts = Optimist::options do
  opt :meeting_id, "Meeting id to archive", :type => String
end

meeting_id = opts[:meeting_id]

props = BigBlueButton.read_props

recording_dir = props['recording_dir']
raw_archive_dir = "#{recording_dir}/raw/#{meeting_id}"
BigBlueButton.logger.info("Setting process dir")
BigBlueButton.logger.info("setting captions dir")
captions_dir = props['captions_dir']

log_dir = props['log_dir']

target_dir = "#{recording_dir}/process/presentation/#{meeting_id}"

# Generate captions.json for API
def create_api_captions_file(captions_meeting_dir, uploads)
  BigBlueButton.logger.info("Generating closed captions for API")

  captions = JSON.parse(File.read("#{captions_meeting_dir}/captions_playback.json"))
  captions_json = []
  captions.each do |track|
    if uploads.any? { |upload| upload['kind'] == 'captions' && upload['lang'] == track['locale'] }
      BigBlueButton.logger.info("Keeping the uploaded captions track for #{track['locale']}")
      next
    end
    caption = {}
    caption[:kind] = :captions
    caption[:label] = track['localeName']
    caption[:lang] = track['locale']
    caption[:source] = :live
    captions_json << caption
  end

  File.write("#{captions_meeting_dir}/captions.json", (captions_json + uploads).to_json)
end

if not FileTest.directory?(target_dir)

  captions_meeting_dir = "#{captions_dir}/#{meeting_id}"

  FileUtils.mkdir_p "#{log_dir}/presentation"
  logger = Logger.new("#{log_dir}/presentation/process-#{meeting_id}.log", 'daily')
  BigBlueButton.logger = logger
  BigBlueButton.logger.info("Processing script captions.rb")
  FileUtils.mkdir_p target_dir

  begin
    BigBlueButton.logger.info("Generating closed captions")
    FileUtils.mkdir_p captions_meeting_dir
    # gen_webvtt writes its own captions.json over the API index: read the uploads first
    uploads = BigBlueButton.read_caption_index(captions_meeting_dir).select { |track| track['source'] == 'upload' }
    events = Nokogiri::XML(File.read("#{raw_archive_dir}/events.xml"))
    ret = BigBlueButton.generate_webvtt(raw_archive_dir, captions_meeting_dir, events, props)
    if ret != 0
      raise "Generating closed caption files failed"
    end

    # The captions API (getRecordingTextTracks) and the caption/presentation integration
    # name the files <kind>_<lang>.vtt, like uploaded tracks; an uploaded track is kept
    Dir.glob("#{captions_meeting_dir}/caption_*.vtt").each do |vtt|
      lang = File.basename(vtt, '.vtt').delete_prefix('caption_')
      if uploads.any? { |upload| upload['kind'] == 'captions' && upload['lang'] == lang }
        FileUtils.rm_f(vtt)
      else
        FileUtils.mv(vtt, File.join(captions_meeting_dir, "captions_#{lang}.vtt"))
      end
    end

    FileUtils.cp("#{captions_meeting_dir}/captions.json", "#{captions_meeting_dir}/captions_playback.json")
    create_api_captions_file(captions_meeting_dir, uploads)
    FileUtils.rm "#{captions_meeting_dir}/captions_playback.json"

  rescue Exception => e
    BigBlueButton.logger.error(e.message)
    e.backtrace.each do |traceline|
      BigBlueButton.logger.error(traceline)
    end
    exit 1
  end

end
