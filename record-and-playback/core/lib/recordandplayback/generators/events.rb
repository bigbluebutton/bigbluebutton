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


require 'rubygems'
require 'time'
require 'nokogiri'
require 'loofah'
require 'set'

module BigBlueButton
  module Events

    # Get the total number of participants
    def self.get_num_participants(events)
      participants_ids = Set.new

      events.xpath("/recording/event[@eventname='ParticipantJoinEvent']").each do |joinEvent|
         userId = joinEvent.at_xpath("userId").text

         #removing "_N" at the end of userId
         userId.gsub!(/_\d*$/, "")

         participants_ids.add(userId)
      end
      participants_ids.length
    end

    # The events that list the page ids of a presentation, in page order: its conversion, and each insert
    # of pages into it (the list after the insert).
    PAGE_LIST_EVENTS =
      "/recording/event[@eventname='ConversionCompletedEvent' or @eventname='PresentationPagesInsertedEvent']"

    # The presentation and the page ids an event of PAGE_LIST_EVENTS lists, or nil when it lists none
    # (a conversion recorded before pages had ids).
    def self.listed_page_ids(event)
      ids = event.at_xpath('pageIds')&.text
      return nil if ids.nil? || ids.empty?

      [event.at_xpath('presentationName').text, ids.split(',')]
    end

    # The pages of each presentation shown in the recording, in page order, keyed by presentation id.
    # A page is identified by an opaque string: the page id, for recordings whose ConversionCompletedEvent
    # lists them (BigBlueButton 4.1 and later); otherwise its 1-based page number, as a string, counted from
    # the files of the presentation in presentation_dir. A presentation always has at least one page: an
    # uploaded image is one page, and older recordings may have no thumbnails for it. A presentation with
    # pages inserted into it has the pages listed by its last insert.
    def self.presentation_page_ids(events, presentation_dir)
      converted = {}
      events.xpath(PAGE_LIST_EVENTS).each do |event|
        presentation, ids = listed_page_ids(event)
        # The last list of a presentation wins.
        converted[presentation] = ids if presentation
      end

      page_ids = {}
      events.xpath("/recording/event[@eventname='SharePresentationEvent']").each do |event|
        presentation = event.at_xpath('presentationName').text
        next if page_ids.key?(presentation)

        page_ids[presentation] = converted.fetch(presentation) do
          num_pages = BigBlueButton::Presentation.get_number_of_pages_for("#{presentation_dir}/#{presentation}")
          (1..[num_pages, 1].max).map(&:to_s)
        end
      end
      page_ids
    end

    # The page each presentation starts at when the recording first shows it, keyed by presentation id: the
    # first page in the list in force at that moment. Pages inserted at the start later on do not change it.
    # page_ids is the result of presentation_page_ids, the fallback for recordings without page ids.
    def self.presentation_first_pages(events, page_ids)
      listed = {}
      first_pages = {}
      events.xpath("#{PAGE_LIST_EVENTS} | /recording/event[@eventname='SharePresentationEvent']").each do |event|
        if event['eventname'] == 'SharePresentationEvent'
          presentation = event.at_xpath('presentationName').text
          next if first_pages.key?(presentation) || !page_ids.key?(presentation)

          first_pages[presentation] = listed.fetch(presentation, page_ids[presentation]).first
        else
          presentation, ids = listed_page_ids(event)
          listed[presentation] = ids if presentation
        end
      end
      first_pages
    end

    # Get the meeting metadata
    def self.get_meeting_metadata(events_xml)
      BigBlueButton.logger.info("Task: Getting meeting metadata")
      doc = Nokogiri::XML(File.read(events_xml))
      metadata = {}
      doc.xpath("recording/metadata").each do |e|
        e.keys.each do |k|
          metadata[k] = e.attribute(k)
        end
      end
      metadata
    end

    def self.get_notes_id(events)
      BigBlueButton.logger.info("Task: Getting notes id")
      notes_id = 'undefined'
      cc_token = '_cc_'
      events.xpath("/recording/event[@eventname='AddPadEvent' or @eventname='PadCreatedEvent']").each do |pad_event|
        pad_id = pad_event.at_xpath('padId').text
        notes_id = pad_id if ! pad_id.include? cc_token
      end
      notes_id
    end


    # Recording formats the meeting opted out of through the
    # meta_bbb-disable-recording-formats create parameter.
    #
    # @param events [Nokogiri::XML::Document] the parsed events.xml
    # @return [Array<String>] lowercased format names, empty when the meeting did not opt out
    def self.disabled_recording_formats(events)
      value = events.at_xpath('/recording/metadata/@bbb-disable-recording-formats')&.value
      return [] if value.nil?

      value.delete('[]')
           .split(',')
           .map { |format| format.strip.downcase }
           .reject(&:empty?)
    end

    # Get the external meeting id
    def self.get_external_meeting_id(events_xml)
      BigBlueButton.logger.info("Task: Getting external meeting id")
      metadata = get_meeting_metadata(events_xml)
      external_meeting_id = {}
      external_meeting_id = metadata['meetingId'] if !metadata['meetingId'].nil?
      external_meeting_id
    end

    # Get the timestamp of the first event.
    def self.first_event_timestamp(events)
      first_event = events.at_xpath('/recording/event[position() = 1]')
      first_event['timestamp'].to_i if first_event && first_event.key?('timestamp')
    end

    # Get the timestamp of the last event.
    def self.last_event_timestamp(events)
      last_event = events.at_xpath('/recording/event[position() = last()]')
      last_event['timestamp'].to_i if last_event && last_event.key?('timestamp')
    end

    # Determine if the start and stop event matched.
    def self.find_video_event_matched(start_events, stop)
      BigBlueButton.logger.info("Task: Finding video events that match")
      start_events.each do |start|
        if (start[:stream] == stop[:stream])
          return start
        end
      end
      return nil
    end

    # Get start video events
    def self.get_start_video_events(events)
      start_events = []
      events.xpath("/recording/event[@eventname='StartWebcamShareEvent']").each do |start_event|
        start_events << {
          start_timestamp: start_event['timestamp'].to_i,
          stream: start_event.at_xpath('stream').text
        }
      end
      start_events
    end

    def self.to_boolean(obj)
      return obj.to_s.downcase == "true"
    end

    def self.is_user_moderator(user_id, list_user_info)
      user_role = list_user_info[user_id]
      if !user_role.nil?
        if user_role == "MODERATOR"
          return true
        else
          return false
        end
      end
      return false
    end

    def self.get_id_from_filename(filename)
      return filename.split("/")[-1].split("-")[1]
    end

    # Moves every video of the user, since a user can share more than one camera.
    # Returns whether any video was moved.
    def self.move_user_videos(user_id, from_videos, to_videos)
      user_videos, other_videos = from_videos.partition do |filename|
        BigBlueButton::Events.get_id_from_filename(filename) == user_id
      end
      from_videos.replace(other_videos)
      to_videos.concat(user_videos)
      !user_videos.empty?
    end

    def self.process_webcamsOnlyForModerator(list_user_info, active_videos, inactive_videos, webcamsOnlyForModerator)
      
      if webcamsOnlyForModerator
        list_user_info.each do |user_id, user_role|
          # If the user is a viewer:
          if !BigBlueButton::Events.is_user_moderator(user_id, list_user_info)
            BigBlueButton::Events.move_user_videos(user_id, active_videos, inactive_videos)
          end
        end
      else
        # If the WebcamsOnlyForModerator is false, all previously inactive videos will become active
        inactive_videos.each do |filename| 
          active_videos << filename
        end
        inactive_videos.clear
      end
    end

    # Build a webcam EDL
    def self.create_webcam_edl(events, archive_dir, show_moderator_viewpoint)
      recording = events.at_xpath('/recording')
      meeting_id = recording['meeting_id']
      event = events.at_xpath('/recording/event[position()=1]')
      initial_timestamp = event['timestamp'].to_i
      event = events.at_xpath('/recording/event[position()=last()]')
      final_timestamp = event['timestamp'].to_i

      video_dir = "#{archive_dir}/video/#{meeting_id}"

      videos = {}
      active_videos = []
      inactive_videos = []
      video_edl = []

      start_times = {}
      original_durations = {}

      video_edl << {
        :timestamp => 0,
        :areas => { :webcam => [] }
      }
      list_user_info = {}
      webcamsOnlyForModerator = false
      if show_moderator_viewpoint
        events.xpath('/recording/event[@module="WEBCAM" or (@module="bbb-webrtc-sfu" and (@eventname="StartWebRTCShareEvent" or @eventname="StopWebRTCShareEvent"))]').each do |event|
          timestamp = event['timestamp'].to_i - initial_timestamp
          # Determine the video filename
          case event['eventname']
          when 'StartWebcamShareEvent', 'StopWebcamShareEvent'
            stream = event.at_xpath('stream').text
            filename = "#{video_dir}/#{stream}.flv"
          when 'StartWebRTCShareEvent', 'StopWebRTCShareEvent'
            uri = event.at_xpath('filename').text
            filename = "#{video_dir}/#{File.basename(uri)}"
          end
          raise "Couldn't determine webcam filename" if filename.nil?
  
          # Add the video to the EDL
          case event['eventname']
          when 'StartWebcamShareEvent', 'StartWebRTCShareEvent'
            videos[filename] = { :timestamp => timestamp }
            active_videos << filename
  
            edl_entry = {
              :timestamp => timestamp,
              :areas => { :webcam => [] }
            }
            active_videos.each do |filename|
              edl_entry[:areas][:webcam] << {
                :filename => filename,
                :timestamp => timestamp - videos[filename][:timestamp]
              }
            end
            video_edl << edl_entry
            start_times[filename] = timestamp
          when 'StopWebcamShareEvent', 'StopWebRTCShareEvent'
            active_videos.delete(filename)
  
            edl_entry = {
              :timestamp => timestamp,
              :areas => { :webcam => [] }
            }
            active_videos.each do |filename|
              edl_entry[:areas][:webcam] << {
                :filename => filename,
                :timestamp => timestamp - videos[filename][:timestamp]
              }
            end
            video_edl << edl_entry
            original_durations[filename] = timestamp - start_times[filename] if start_times.include?(filename)
          end
        end
      else
        events.xpath('/recording/event[@module="WEBCAM" or (@module="bbb-webrtc-sfu" and (@eventname="StartWebRTCShareEvent" or @eventname="StopWebRTCShareEvent")) or (@module="PARTICIPANT" and (@eventname="ParticipantStatusChangeEvent" or @eventname="ParticipantJoinEvent")) or @eventname="WebcamsOnlyForModeratorEvent" or @eventname="MeetingConfigurationEvent"]').each do |event|
          timestamp = event['timestamp'].to_i - initial_timestamp

          # Determine the video filename if event is as the following
          case event['eventname']
          when 'StartWebcamShareEvent', 'StopWebcamShareEvent'
            stream = event.at_xpath('stream').text
            filename = "#{video_dir}/#{stream}.flv"
          when 'StartWebRTCShareEvent', 'StopWebRTCShareEvent'
            uri = event.at_xpath('filename').text
            filename = "#{video_dir}/#{File.basename(uri)}"
          end

          # Add the video to the EDL
          case event['eventname']
          when 'StartWebcamShareEvent', 'StartWebRTCShareEvent'
            userId = BigBlueButton::Events.get_id_from_filename(filename)
            is_in_forbidden_period = webcamsOnlyForModerator

            if (!is_in_forbidden_period) || (is_in_forbidden_period && BigBlueButton::Events.is_user_moderator(userId, list_user_info))
              
              videos[filename] = { :timestamp => timestamp }
              active_videos << filename


              edl_entry = {
                :timestamp => timestamp,
                :areas => { :webcam => [] }
              }
              active_videos.each do |filename|
                edl_entry[:areas][:webcam] << {
                  :filename => filename,
                  :timestamp => timestamp - videos[filename][:timestamp]
                }
              end
              video_edl << edl_entry
            elsif is_in_forbidden_period && !BigBlueButton::Events.is_user_moderator(userId, list_user_info)
              inactive_videos << filename
              videos[filename] = { :timestamp => timestamp }
            end
            start_times[filename] = timestamp
          when 'StopWebcamShareEvent', 'StopWebRTCShareEvent'
            userId = BigBlueButton::Events.get_id_from_filename(filename)
            is_in_forbidden_period = webcamsOnlyForModerator

            if (!is_in_forbidden_period) || (is_in_forbidden_period && BigBlueButton::Events.is_user_moderator(userId, list_user_info))
              active_videos.delete(filename)

              edl_entry = {
                :timestamp => timestamp,
                :areas => { :webcam => [] }
              }
              active_videos.each do |filename|
                edl_entry[:areas][:webcam] << {
                  :filename => filename,
                  :timestamp => timestamp - videos[filename][:timestamp]
                }
              end
              video_edl << edl_entry
            elsif is_in_forbidden_period && !BigBlueButton::Events.is_user_moderator(userId, list_user_info)
              inactive_videos.delete(filename)
            end
            original_durations[filename] = timestamp - start_times[filename] if start_times.include?(filename)
          when "ParticipantJoinEvent"
            user_id = event.at_xpath('userId').text
            list_user_info[user_id] = event.at_xpath('role').text

          when "ParticipantStatusChangeEvent"
            is_in_forbidden_period = webcamsOnlyForModerator
            userId = ""

            if event.at_xpath('status').text == "role" 
              userId = event.at_xpath('userId').text

              if is_in_forbidden_period && event.at_xpath('value').text == "MODERATOR"
                if BigBlueButton::Events.move_user_videos(userId, inactive_videos, active_videos)
                  edl_entry = {
                    :timestamp => timestamp,
                    :areas => { :webcam => [] }
                  }
                  active_videos.each do |filename|
                    edl_entry[:areas][:webcam] << {
                      :filename => filename,
                      :timestamp => timestamp - videos[filename][:timestamp]
                    }
                  end
                  video_edl << edl_entry
                end
              elsif is_in_forbidden_period && event.at_xpath('value').text == "VIEWER"
                if BigBlueButton::Events.move_user_videos(userId, active_videos, inactive_videos)
                  edl_entry = {
                    :timestamp => timestamp,
                    :areas => { :webcam => [] }
                  }
                  active_videos.each do |filename|
                    edl_entry[:areas][:webcam] << {
                      :filename => filename,
                      :timestamp => timestamp - videos[filename][:timestamp]
                    }
                  end
                  video_edl << edl_entry
                end
              end
              user_id = event.at_xpath('userId').text
              list_user_info[user_id] = event.at_xpath('value').text
            end

          when "MeetingConfigurationEvent"
            webcamsOnlyForModerator = BigBlueButton::Events.to_boolean(event.at_xpath('webcamsOnlyForModerator').text)

          when "WebcamsOnlyForModeratorEvent"
            webcamsOnlyElement = event.at_xpath("webcamsOnlyForModerator")
            # Handle typo in some BigBlueButton versions
            webcamsOnlyElement = event.at_xpath("webacmsOnlyForModerator") if webcamsOnlyElement.nil?

            webcamsOnlyForModerator = BigBlueButton::Events.to_boolean(webcamsOnlyElement.text)

            # Change active and inactive videos.
            BigBlueButton::Events.process_webcamsOnlyForModerator(list_user_info, active_videos, inactive_videos, webcamsOnlyForModerator)
            
            edl_entry = {
              :timestamp => timestamp,
              :areas => { :webcam => [] }
            }
            active_videos.each do |filename|
              edl_entry[:areas][:webcam] << {
                :filename => filename,
                :timestamp => timestamp - videos[filename][:timestamp]
              }
            end
            video_edl << edl_entry
          end
        end
      end

      video_edl.each do |edl_entry|
        edl_entry[:areas]&.each do |_name, area_videos|
          area_videos&.each do |video|
            video[:original_duration] = original_durations[video[:filename]] if original_durations.include?(video[:filename])
          end
        end
      end

      video_edl << {
        :timestamp => final_timestamp - initial_timestamp,
        :areas => { :webcam => [] }
      }

      return video_edl
    end

    def self.get_matched_start_and_stop_deskshare_events(events)
      last_timestamp = BigBlueButton::Events.last_event_timestamp(events)
      deskshare_start_events = BigBlueButton::Events.get_start_deskshare_events(events)
      deskshare_stop_events = BigBlueButton::Events.get_stop_deskshare_events(events)
      return BigBlueButton::Events.match_start_and_stop_deskshare_events(
        deskshare_start_events,
        deskshare_stop_events,
        last_timestamp)
    end

    # Match the start and stop events.
    def self.match_start_and_stop_deskshare_events(start_events, stop_events, last_timestamp)
      BigBlueButton.logger.info("Task: Matching the start and stop deskshare events")
      matched_events = []
      start_events.each do |start|
        stop = find_video_event_matched(stop_events, start)
        if stop
          start[:stop_timestamp] = stop[:stop_timestamp]
        else
          start[:stop_timestamp] = last_timestamp
        end
        matched_events << start
      end
      matched_events.sort { |a, b| a[:start_timestamp] <=> b[:start_timestamp] }
    end

    def self.get_start_deskshare_events(events)
      start_events = []
      events.xpath('/recording/event[@module="Deskshare" or (@module="bbb-webrtc-sfu" and @eventname="StartWebRTCDesktopShareEvent")]').each do |start_event|
        case start_event['eventname']
        when 'DeskshareStartedEvent'
          filename = start_event.at_xpath('file').text
          filename = File.basename(filename)
        when 'StartWebRTCDesktopShareEvent'
          uri = start_event.at_xpath('filename').text
          filename = File.basename(uri)
        else
          next
        end

        start_events << {
          start_timestamp: start_event['timestamp'].to_i,
          stream: filename
        }
      end
      start_events.sort {|a, b| a[:start_timestamp] <=> b[:start_timestamp]}
    end

    def self.get_stop_deskshare_events(events)
      BigBlueButton.logger.info("Task: Getting stop DESKSHARE events")
      stop_events = []
      events.xpath('/recording/event[@module="Deskshare" or (@module="bbb-webrtc-sfu" and @eventname="StopWebRTCDesktopShareEvent")]').each do |stop_event|
        case stop_event['eventname']
        when 'DeskshareStoppedEvent'
          filename = stop_event.at_xpath('file').text
          filename = File.basename(filename)
        when 'StopWebRTCDesktopShareEvent'
          uri = stop_event.at_xpath('filename').text
          filename = File.basename(uri)
        else
          next
        end

        stop_events << {
          stop_timestamp: stop_event['timestamp'].to_i,
          stream: filename
        }
      end
      stop_events.sort {|a, b| a[:stop_timestamp] <=> b[:stop_timestamp]}
    end

    # Create a video EDL for the deskshare area
    #
    # This EDL does not have recording marks pre-applied.
    #
    # @param events [Nokogiri::XML::Document] the events.xml file
    # @param archive_dir [String] the directory containing the raw recording data
    # @return [Array<Hash<Symbol, Object>>] the EDL for the deskshare area
    def self.create_deskshare_edl(events, archive_dir)
      initial_timestamp = BigBlueButton::Events.first_event_timestamp(events)
      final_timestamp = BigBlueButton::Events.last_event_timestamp(events)

      offset_entry = BigBlueButton::Events.edl_entry_offset_video

      deskshare_edl = []
      start_times = {}
      original_durations = {}

      deskshare_edl << {
        timestamp: 0,
        areas: { deskshare: [] },
      }

      events.xpath('/recording/event').each do |event|
        timestamp = event['timestamp'].to_i - initial_timestamp

        # Determine the deskshare video filename
        # Separated out to reduce duplication, since this is needed for both start and stop events.
        case [event['module'], event['eventname']]
        when %w[Deskshare DeskshareStartedEvent], %w[Deskshare DeskshareStoppedEvent]
          filename = event.at_xpath('file').text
          filename = "#{archive_dir}/deskshare/#{File.basename(filename)}"
        when %w[bbb-webrtc-sfu StartWebRTCDesktopShareEvent], %w[bbb-webrtc-sfu StopWebRTCDesktopShareEvent]
          uri = event.at_xpath('filename').text
          filename = "#{archive_dir}/deskshare/#{File.basename(uri)}"
        end

        # Main event handling
        case [event['module'], event['eventname']]
        when %w[Deskshare DeskshareStartedEvent], %w[bbb-webrtc-sfu StartWebRTCDesktopShareEvent]
          raise "Couldn't determine video filename" if filename.nil?

          # Create a new EDL entry with the new deskshare video added
          last_entry = deskshare_edl.last
          new_entry = offset_entry.call(last_entry, timestamp - last_entry[:timestamp])
          new_entry[:timestamp] = timestamp
          new_entry[:areas][:deskshare] << { filename: filename, timestamp: 0 }
          deskshare_edl << new_entry
          start_times[filename] = timestamp

        when %w[Deskshare DeskshareStoppedEvent], %w[bbb-webrtc-sfu StopWebRTCDesktopShareEvent]
          raise "Couldn't determine video filename" if filename.nil?

          # Create a new EDL entry with the deskshare video removed
          last_entry = deskshare_edl.last
          new_entry = offset_entry.call(last_entry, timestamp - last_entry[:timestamp])
          new_entry[:timestamp] = timestamp
          new_entry[:areas][:deskshare].reject! { |file| file[:filename] == filename }
          deskshare_edl << new_entry
          original_durations[filename] = timestamp - start_times[filename] if start_times.include?(filename)
        end
      end

      # Add the original duration information to the edl entries
      deskshare_edl.each do |edl_entry|
        edl_entry[:areas]&.each do |_name, videos|
          videos&.each do |video|
            video[:original_duration] = original_durations[video[:filename]] if original_durations.include?(video[:filename])
          end
        end
      end

      # Terminating EDL entry to set final segment duration
      deskshare_edl << {
        timestamp: final_timestamp - initial_timestamp,
        areas: {},
      }

      deskshare_edl
    end

    # Create a video EDL for the presentation area
    #
    # This EDL does not have recording marks pre-applied.
    #
    # The :presentation_used condition describes whether the presentation area should be visible in
    # the recording. It is kept `false` until a new presentation is shared, the slide is changed,
    # or a mark is drawn on the whiteboard. Afterwards, the value will be `true`.
    #
    # @param events [Nokogiri::XML::Document] the events.xml file
    # @param archive_dir [String] the directory containing the raw recording data (events.xml file)
    # @param process_dir [String] the directory for output files from processing
    # @return [Array<Hash<Symbol, Object>>] the EDL for the presentation area
    def self.create_presentation_edl(events, archive_dir, process_dir)
      initial_timestamp = BigBlueButton::Events.first_event_timestamp(events)
      final_timestamp = BigBlueButton::Events.last_event_timestamp(events)

      video_source = BigBlueButton::EDL::Video::PresentationVideoSource.new(archive_dir, process_dir)

      presentation_edl = []
      presentation_used = false
      presentation_edl << {
        timestamp: 0,
        areas: { presentation: [{ filename: :presentation, source: video_source, timestamp: 0 }] },
        conditions: {
          presentation_used: presentation_used,
        },
      }

      pres_events = events.xpath('/recording/event')
      seen_share_presentation = false

      pres_events.each do |event|
        timestamp = event['timestamp'].to_i - initial_timestamp

        case event['eventname']
        # The following events are considered to indicate that the presentation
        # area was actively used during the session.
        when 'AddShapeEvent', 'ModifyTextEvent', 'UndoShapeEvent',
            'ClearPageEvent', 'AddTldrawShapeEvent', 'DeleteTldrawShapeEvent'
          BigBlueButton.logger.debug("Seen a #{event['eventname']} event, presentation area used.")
          presentation_used = true
        when 'SharePresentationEvent'
          # We ignore the first SharePresentationEvent, since it's the default
          # presentation
          if seen_share_presentation
            BigBlueButton.logger.debug('Have a non-default SharePresentation')
            presentation_used = true
          else
            BigBlueButton.logger.debug('Skipping default SharePresentation')
            seen_share_presentation = true
          end
        when 'GotoSlideEvent'
          slide = event.at_xpath('./slide').content.to_i
          # We ignore the 'GotoSlideEvent' for page 0 (first page)
          if slide == 0
            BigBlueButton.logger.debug('Ignoring GotoSlide with default slide #')
          else
            BigBlueButton.logger.debug("Switched to slide #{slide}")
            presentation_used = true
          end
        else
          next
        end

        # Don't create a new entry if the condition has not changed
        next if presentation_used == presentation_edl.dig(-1, :conditions, :presentation_used)

        presentation_edl << {
          timestamp: timestamp,
          areas: { presentation: [{ filename: :presentation, source: video_source, timestamp: timestamp }] },
          conditions: {
            presentation_used: presentation_used,
          },
        }
        break
      end

      presentation_edl << {
        timestamp: final_timestamp - initial_timestamp,
        areas: { presentation: [] },
      }

      presentation_edl
    end

    # Create a video EDL for layout events
    #
    # This EDL does not have recording marks pre-applied.
    #
    # This EDL does not actually define any video areas. It only provides conditions, which reflect
    # layout changes pushed by the presenter in the meeting.
    #
    # The :presentation_is_open condition describes whether the "main content area" (which
    # typically contains the presentation area, screensharing, or webcam as content) is currently
    # visible. If it is not visible, the webcam grid is expected to fill the entire recording area.
    # The :screenshare_as_content conditions describes whether the screenshare replaces the
    # presentation in the main content area.
    #
    # @param events [Nokogiri::XML::Document] the events.xml file
    # @return [Array<Hash<Symbol, Object>>] the EDL containing layout conditions
    def self.create_layout_edl(events)
      initial_timestamp = BigBlueButton::Events.first_event_timestamp(events)
      final_timestamp = BigBlueButton::Events.last_event_timestamp(events)

      # Assume the presentation is open by default for compatibility
      presentation_is_open = true
      # Assume screenshare as content (screenshare replaces presentation) is true by default for
      # compatibility
      screenshare_as_content = true
      # Initialize the EDL with the default state
      layout_edl = [
        {
          timestamp: 0,
          areas: {},
          conditions: {
            presentation_is_open: presentation_is_open,
            screenshare_as_content: screenshare_as_content,
          },
        },
      ]

      events.xpath('/recording/event').each do |event|
        timestamp = event['timestamp'].to_i - initial_timestamp

        case [event['module'], event['eventname']]
        when %w[PARTICIPANT LayoutBroadcastedEvent]
          pio_el = event.at_xpath('presentationIsOpen')
          presentation_is_open = pio_el.content.casecmp?('true') if pio_el

        when %w[PARTICIPANT SetScreenshareAsContentEvent]
          sac_el = event.at_xpath('screenshareAsContent')
          screenshare_as_content = sac_el.content.casecmp?('true') if sac_el

        else
          next
        end

        # Don't create a new entry if none of the conditions have changed
        next if layout_edl.dig(-1, :conditions, :presentation_is_open) == presentation_is_open &&
                layout_edl.dig(-1, :conditions, :screenshare_as_content) == screenshare_as_content

        layout_edl << {
          timestamp: timestamp,
          areas: {},
          conditions: {
            presentation_is_open: presentation_is_open,
            screenshare_as_content: screenshare_as_content,
          },
        }
      end

      # Add a terminating event at the meeting end
      layout_edl << {
        timestamp: final_timestamp - initial_timestamp,
        areas: {},
      }

      layout_edl
    end

    def self.edl_entry_offset_audio
      return Proc.new do |edl_entry, offset|
        new_entry = { audios: [] }
        if edl_entry[:audios]
          edl_entry[:audios].each do |audio|
            new_entry[:audios] << audio.merge(
              filename: audio[:filename],
              timestamp: audio[:timestamp] + offset
            )
          end
        end
        if edl_entry[:original_duration]
          new_entry[:original_duration] = edl_entry[:original_duration]
        end
        new_entry
      end
    end
    def self.edl_empty_entry_audio
      return Proc.new do
        { audio: nil }
      end
    end

    def self.edl_match_recording_marks_audio(edl, events, start_time, end_time)
      edl_entry_offset = BigBlueButton::Events.edl_entry_offset_audio
      edl_empty_entry = BigBlueButton::Events.edl_empty_entry_audio
      return BigBlueButton::Events.edl_match_recording_marks(edl, events,
                      edl_entry_offset, edl_empty_entry, start_time, end_time)
    end

    def self.edl_entry_offset_video
      proc do |edl_entry, offset|
        new_entry = { areas: {}, conditions: {} }
        edl_entry[:areas].each do |area, videos|
          new_entry[:areas][area] = []
          videos.each do |video|
            new_entry[:areas][area] << video.merge(timestamp: video[:timestamp] + offset)
          end
        end
        new_entry[:conditions].replace(edl_entry.fetch(:conditions, {}))
        new_entry
      end
    end

    def self.edl_empty_entry_video
      proc do
        { areas: {}, conditions: {} }
      end
    end

    def self.edl_match_recording_marks_video(edl, events, start_time, end_time)
      edl_entry_offset = BigBlueButton::Events.edl_entry_offset_video
      edl_empty_entry = BigBlueButton::Events.edl_empty_entry_video
      return BigBlueButton::Events.edl_match_recording_marks(edl, events,
                      edl_entry_offset, edl_empty_entry, start_time, end_time)
    end

    def self.edl_apply_start_stop_events(edl, edl_entry_offset, edl_empty_entry, start_stop_events)
      last_stop_timestamp = 0
      offset = 0

      new_edl = [ edl_empty_entry.call ]

      # Do a sanity check on the values
      if edl.first[:timestamp] > start_stop_events.first[:start_timestamp]
        raise "Recording start event is before first EDL entry"
      end
      if edl.last[:timestamp] < start_stop_events.last[:stop_timestamp]
        raise "Recording stop event is after last EDL entry"
      end

      output_i = 0

      # Loop over all the recorded intervals to build the new edl
      start_stop_events.each do |start_stop_event|
        BigBlueButton.logger.debug("Recording interval: #{start_stop_event[:start_timestamp]} to #{start_stop_event[:stop_timestamp]}")
        offset += start_stop_event[:start_timestamp] - last_stop_timestamp
        BigBlueButton.logger.debug("Offset is now #{offset}")

        input_i = 0

        # Find the last EDL event from before or at the recording start
        loop do
          break if input_i + 1 >= edl.length
          break if edl[input_i+1][:timestamp] > start_stop_event[:start_timestamp]
          input_i += 1
        end

        BigBlueButton.logger.debug("Found last event prior to recording start:")
        BigBlueButton.logger.debug(BigBlueButton.hash_to_str(edl[input_i]))

        # Add the first event, trimming the start as needed.
        initial_trim = start_stop_event[:start_timestamp] - edl[input_i][:timestamp]
        BigBlueButton.logger.debug("Have to trim #{initial_trim}")
        new_edl[output_i] = edl_entry_offset.call(edl[input_i], initial_trim)
        new_edl[output_i][:timestamp] = start_stop_event[:start_timestamp] - offset
        BigBlueButton.logger.debug("New event at recording start:")
        BigBlueButton.logger.debug(BigBlueButton.hash_to_str(new_edl[output_i]))
        output_i += 1

        # Add the intervening events up to the stop
        loop do
          input_i += 1
          break if input_i >= edl.length
          break if edl[input_i][:timestamp] >= start_stop_event[:stop_timestamp]

          new_edl[output_i] = edl_entry_offset.call(edl[input_i], 0)
          new_edl[output_i][:timestamp] = edl[input_i][:timestamp] - offset

          output_i += 1
        end

        # Add a terminating event at the stop timestamp
        new_edl[output_i] = edl_empty_entry.call
        new_edl[output_i][:timestamp] = start_stop_event[:stop_timestamp] - offset

        # Note that output_i isn't incremented here
        # In the next loop iteration, the terminating entry will be replaced
        # with the next video start.

        last_stop_timestamp = start_stop_event[:stop_timestamp]
      end

      return new_edl
    end

    def self.get_start_stop_events_for_edl(events, start_time, end_time)
      initial_timestamp = BigBlueButton::Events.first_event_timestamp(events)
      start_stop_events = BigBlueButton::Events.match_start_and_stop_rec_events(
              BigBlueButton::Events.get_start_and_stop_rec_events(events))
      start_stop_events = BigBlueButton::Events.trim_start_and_stop_rec_events(
                        start_stop_events, start_time, end_time)

      # Convert to 0-based timestamps to match the edl entries
      start_stop_events.each do |record_event|
        record_event[:start_timestamp] -= initial_timestamp
        record_event[:stop_timestamp] -= initial_timestamp
      end
    end

    def self.edl_match_recording_marks(edl, events,
                                       edl_entry_offset, edl_empty_entry,
                                       start_time, end_time)
      start_stop_events = BigBlueButton::Events.get_start_stop_events_for_edl(events, start_time, end_time)
      return BigBlueButton::Events.edl_apply_start_stop_events(edl, edl_entry_offset, edl_empty_entry, start_stop_events)
    end

    @remove_link_event_prefix = Loofah::Scrubber.new do |node|
      node['href'] = node['href'][6..-1] if node.name == 'a' && node['href'] && node['href'].start_with?('event:')
    end

    def self.linkify(text)
      html = Loofah.fragment(text)
      html.scrub!(@remove_link_event_prefix).scrub!(:strip).scrub!(:nofollow).scrub!(:unprintable)
      html.to_html
    end

    # Images pasted into chat, shared notes or the whiteboard, and files attached
    # to chat messages, are served by the bbb-file-upload service at
    # /bigbluebutton/fileUpload/{meetingId}/{file}, an endpoint that only answers
    # during the meeting (auth by live session, and the files are cleaned up
    # afterwards). The archive copies those files into the recording package's
    # file-uploads/ directory, so every reference to them (chat message HTML,
    # tldraw shape data) must be rewritten to the recording-relative path before
    # it is written to the playback files, or they 404 on playback. The
    # extensions are the types bbb-file-upload accepts. The meetingId in the
    # source URL is dropped on purpose: uploads of the whole meeting family are
    # flattened into one file-uploads/ directory (the file names are uuids, so
    # they never collide) - see the archive step.
    FILE_UPLOAD_URL_REGEX = %r{/bigbluebutton/fileUpload/[A-Za-z0-9-]+/([A-Za-z0-9][A-Za-z0-9-]*\.(?:png|jpe?g|gif|webp|pdf|mp4|mp3))}i.freeze

    def self.rewrite_file_upload_urls(text, record_id)
      return text if text.nil?

      # The file-uploads directory name is part of the recording format.
      # Must match bbb-file-upload, bbb-shared-notes-server, the bbb-file-upload
      # nginx template and the record-and-playback scripts.
      text.gsub(FILE_UPLOAD_URL_REGEX, "/presentation/#{record_id}/file-uploads/\\1")
    end

    # The internal ids of a meeting's breakout rooms, as recorded in events.xml
    # (empty if it had none). Used by the archive to also collect the uploads of
    # every room in the meeting family.
    def self.get_breakout_room_ids(events)
      events.xpath('/recording/breakoutRooms/breakoutRoom').map { |node| node.text.strip }.reject(&:empty?)
    end

    # Build a map of users name
    def self.user_name_map(events)
      map = {}

      events.xpath('/recording/event[@module="PARTICIPANT" and @eventname="ParticipantJoinEvent"]').each do |event|
        internal_id = event.at_xpath('./userId')&.content
        user_name = event.at_xpath('./name')&.content
        map[internal_id] = user_name
      end

      map
    end

    # Build a map of internal user IDs to anonymized names. This can be used to anonymize users in
    # chat, cursor overlays, etc.
    def self.anonymous_user_map(events, moderators: false)
      viewer_count = 0
      moderator_count = 0

      external_map = {}
      map = {}

      events.xpath('/recording/event[@module="PARTICIPANT" and @eventname="ParticipantJoinEvent"]').each do |event|
        internal_id = event.at_xpath('./userId')&.content
        next if internal_id.nil?

        external_id = event.at_xpath('./externalUserId')&.content || internal_id
        name = external_map.fetch(external_id) do
          role = event.at_xpath('./role').content
          new_name = \
            if role == 'MODERATOR' && moderators
              moderator_count += 1
              "Moderator #{moderator_count}"
            elsif role == 'MODERATOR'
              event.at_xpath('./name')&.content
            else
              viewer_count += 1
              "Viewer #{viewer_count}"
            end
          external_map[external_id] = new_name unless new_name.nil?
        end
        map[internal_id] = name unless name.nil?
      end

      map
    end

    def self.get_chat_reactions(events)
      reactions = {}
      events.xpath('/recording/event').each do |event|
        case [event[:module], event[:eventname]]
        when %w[CHAT SendPublicChatMessageReactionRecordEvent]
          reaction_emoji = event.at_xpath('./reactionEmoji')&.content
          message_id = event.at_xpath('./messageId')&.content
          next if message_id.nil? || reaction_emoji.nil?
          reactions[message_id] ||= {}
          reactions[message_id][reaction_emoji] = (reactions[message_id][reaction_emoji] || 0) + 1
        when %w[CHAT DeletePublicChatMessageReactionRecordEvent]
          reaction_emoji = event.at_xpath('./reactionEmoji')&.content
          message_id = event.at_xpath('./messageId')&.content
          next if message_id.nil? || reaction_emoji.nil?
          # Check if there is any of that emoji to be deleted
          next unless reactions[message_id]&.key?(reaction_emoji)
          if reactions[message_id][reaction_emoji] > 1
            reactions[message_id][reaction_emoji] -= 1
          else
            reactions[message_id].delete(reaction_emoji)
            reactions.delete(message_id) if reactions[message_id].empty?
          end
        end
      end
      reactions
    end

    # Get a list of chat events, with start/end time for segments and recording marks applied.
    # Optionally anonymizes chat participant names.
    # Reads the keys 'anonymize_chat' and 'anonymize_chat_moderators' from bbb_props, but allows
    # per-meeting override using the create meta params 'meta_bbb-anonymize-chat' and
    # 'meta_bbb-anonymize-chat-moderators'
    # Each event in the return value has the following properties:
    #   in: 0-based milliseconds timestamp of when chat was sent
    #   out: 0-based milliseconds timestamp of when chat was cleared (or nil if chat was never cleared)
    #   sender_id: The internal user id of the sender (can be nil on really old BBB versions)
    #   sender: The display name of the sender
    #   message: The chat message, with link cleanup already applied
    #   date: The real time of when the message was sent (if available) as a DateTime
    def self.get_chat_events(events, start_time, end_time, bbb_props = {})
      BigBlueButton.logger.info('Getting chat events')

      initial_timestamp = first_event_timestamp(events)
      start_time -= initial_timestamp
      end_time -= initial_timestamp

      last_stop_timestamp = start_time
      offset = start_time
      # Recordings without status events are assumed to have been recorded from the beginning
      record = events.at_xpath('/recording/event[@eventname="RecordStatusEvent"]').nil?

      # Load the anonymize settings; defaults from bigbluebutton.yml, override with meta params
      metadata = events.at_xpath('/recording/metadata')
      anonymize_senders = metadata['bbb-anonymize-chat'] unless metadata.nil?
      anonymize_senders = bbb_props['anonymize_chat'] if anonymize_senders.nil?
      anonymize_senders = anonymize_senders.to_s.casecmp?('true')
      anonymize_moderators = metadata['bbb-anonymize-chat-moderators'] unless metadata.nil?
      anonymize_moderators = bbb_props['anonymize_chat_moderators'] if anonymize_moderators.nil?
      anonymize_moderators = anonymize_moderators.to_s.casecmp?('true')

      user_map = anonymize_senders ? anonymous_user_map(events, moderators: anonymize_moderators) : user_name_map(events);
      reaction_emoji = get_chat_reactions(events)
      chats = []
      events.xpath('/recording/event').each do |event|
        timestamp = event[:timestamp].to_i - initial_timestamp
        break if timestamp >= end_time

        case [event[:module], event[:eventname]]
        when %w[CHAT PublicChatEvent]
          next if timestamp < start_time || !record

          date = event.at_xpath('./date')&.content
          date = DateTime.iso8601(date) unless date.nil?
          sender = event.at_xpath('./sender')&.content
          sender_id = event.at_xpath('./senderId')&.content
          senderRole = event.at_xpath('./senderRole')&.content
          chatEmphasizedText = event.at_xpath('./chatEmphasizedText')&.content
          message_id = event.at_xpath('./messageId')&.content
          replyToMessageId = event.at_xpath('./replyToMessageId')&.content

          chats << {
            id: message_id,
            in: timestamp - offset,
            out: nil,
            sender_id: sender_id,
            sender: sender_id.nil? ? sender : user_map.fetch(sender_id, sender_id),
            senderRole: senderRole,
            chatEmphasizedText: chatEmphasizedText,
            replyToMessageId: replyToMessageId,
            message: linkify(event.at_xpath('./message').content.strip),
            reactions: reaction_emoji[message_id],
            date: date,
          }
        when %w[CHAT ClearPublicChatEvent]
          next if timestamp < start_time

          clear_timestamp = (record ? timestamp : last_stop_timestamp) - offset
          chats.each do |chat|
            chat[:out] = clear_timestamp if chat[:out].nil?
          end
        when %w[CHAT DeletePublicChatMessageRecordEvent]
          next if timestamp < start_time
          message_id = event.at_xpath('./messageId')&.content

          # Delete messages that reply to this message first
          messagesReply = chats.select{|message| message[:replyToMessageId] == message_id}
          messagesReply.each { |message| chats.delete(message) }

          # Properly delete this message
          index_to_be_deleted = chats.index { |message| message[:id] === message_id }
          chats.delete_at(index_to_be_deleted) unless index_to_be_deleted.nil?
        when %w[CHAT EditPublicChatMessageRecordEvent]
          next if timestamp < start_time
          message_id = event.at_xpath('./messageId')&.content
          new_message_content = event.at_xpath('./message')&.content&.strip
          index_to_be_edited = chats.index { |message| message[:id] === message_id }
          chats[index_to_be_edited][:message] = linkify(new_message_content) unless index_to_be_edited.nil?
          chats[index_to_be_edited][:lastEditedTimestamp] = timestamp unless index_to_be_edited.nil?
        when %w[PARTICIPANT RecordStatusEvent]
          record = event.at_xpath('status').content == 'true'
          next if timestamp < start_time

          if record
            offset += timestamp - last_stop_timestamp
          else
            last_stop_timestamp = timestamp
          end
        end
      end

      chats
    end

    def self.get_record_status_events(events_xml)
      BigBlueButton.logger.info "Getting record status events"
      rec_events = []
      events_xml.xpath("recording/event[@eventname='RecordStatusEvent']").each do |event|
        s = { :timestamp => event['timestamp'].to_i }
        rec_events << s
      end
      rec_events.sort_by {|a| a[:timestamp]}
    end

    def self.get_external_video_events(events_xml)
      BigBlueButton.logger.info "Getting external video events"
      external_videos_events = []
      events_xml.xpath("recording/event[@eventname='StartExternalVideoRecordEvent']").each do |event|
        s = {
          :timestamp => event['timestamp'].to_i,
          :external_video_url => event.at_xpath("externalVideoUrl").text
        }
        external_videos_events << s
      end
      events_xml.xpath("recording/event[@eventname='StopExternalVideoRecordEvent']").each do |event|
        s = { :timestamp => event['timestamp'].to_i }
        external_videos_events << s
      end
      sorted = external_videos_events.sort_by {|a| a[:timestamp]}
      paired = []
      sorted.each_with_index do |event, i|
        if event.key?(:external_video_url)
          paired << event
          nxt = sorted[i+1]
          paired << nxt if nxt && !nxt.key?(:external_video_url)
        end
      end
      paired
    end

    # Get events when the moderator wants the recording to start or stop
    def self.get_start_and_stop_rec_events(events_xml, allow_empty_events=false)
      BigBlueButton.logger.info "Getting start and stop rec button events"
      rec_events = BigBlueButton::Events.get_record_status_events(events_xml)
      if !allow_empty_events and rec_events.empty?
        # old recording generated in a version without the record button
        rec_events << { :timestamp => BigBlueButton::Events.first_event_timestamp(events_xml) }
      end
      if rec_events.size.odd?
        # user did not click on the record button to stop the recording
        rec_events << { :timestamp => BigBlueButton::Events.last_event_timestamp(events_xml) }
      end
      rec_events.sort_by {|a| a[:timestamp]}
    end

    # Get events when the moderator wants the recording to start or stop
    def self.get_start_and_stop_external_video_events(events_xml)
      BigBlueButton.logger.info "Getting start and stop externalvideo events"
      external_video_events = BigBlueButton::Events.get_external_video_events(events_xml)
      if external_video_events.size.odd?
        # user did not click to stop external video before ending meeting
        external_video_events << { :timestamp => BigBlueButton::Events.last_event_timestamp(events_xml) }
      end
      external_video_events.sort_by {|a| a[:timestamp]}
    end

    # Match recording start and stop events
    def self.match_start_and_stop_rec_events(rec_events)
      BigBlueButton.logger.info ("Matching record events")
      matched_rec_events = []
      rec_events.each_with_index do |evt,i|
        if i.even?
          matched_rec_events << {
            :start_timestamp => evt[:timestamp],
            :stop_timestamp => rec_events[i + 1][:timestamp]
          }
        end
      end
      matched_rec_events
    end

    # Match external video start and stop events
    def self.match_start_and_stop_external_video_events(external_video_events)
      BigBlueButton.logger.info ("Matching external video events")
      matched_external_video_events = []
      external_video_events.each_with_index do |evt,i|
        if i.even?
          matched_external_video_events << {
            :start_timestamp => evt[:timestamp],
            :stop_timestamp => external_video_events[i + 1][:timestamp],
            :external_video_url => evt[:external_video_url],
          }
        end
      end
      matched_external_video_events
    end

    # Adjust the recoding start and stop events to trim them to a meeting
    # segment
    def self.trim_start_and_stop_rec_events(rec_events, start, stop)
      trimmed_rec_events = []
      rec_events.each do |event|
        if event[:start_timestamp] <= start and event[:stop_timestamp] <= start
          next
        end
        if event[:start_timestamp] >= stop and event[:stop_timestamp] >= stop
          next
        end
        new_event = {
          start_timestamp: event[:start_timestamp],
          stop_timestamp: event[:stop_timestamp]
        }
        if new_event[:start_timestamp] < start
          new_event[:start_timestamp] = start
        end
        if new_event[:stop_timestamp] > stop
          new_event[:stop_timestamp] = stop
        end
        trimmed_rec_events << new_event
      end
      return trimmed_rec_events
    end

    # Calculate the length of the final recording from the start/stop events
    def self.get_recording_length(events)
      duration = 0
      start_stop_events = BigBlueButton::Events.match_start_and_stop_rec_events(
              BigBlueButton::Events.get_start_and_stop_rec_events(events))
      start_stop_events.each do |start_stop|
        duration += start_stop[:stop_timestamp] - start_stop[:start_timestamp]
      end
      duration
    end

    # Check whether any webcams were shared during the recording
    # This can be used to e.g. skip webcam processing or change the layout
    # of the final recording
    # TODO: check only within recording start/stop markers?
    def self.have_webcam_events(events_xml)
      BigBlueButton.logger.debug("Checking if webcams were used...")
      webcam_events = events_xml.xpath('/recording/event[@eventname="StartWebcamShareEvent" or @eventname="StartWebRTCShareEvent"]')
      if webcam_events.length > 0
        BigBlueButton.logger.debug("Webcam events seen in recording")
        return true
      else
        BigBlueButton.logger.debug("No webcam events were seen in recording")
        return false
      end
    end

    # Check whether any desktop sharing was performed during the recording
    # This can be used to e.g. skip deskshare processing or change the layout
    # of the final recording
    # TODO: check only within recording start/stop markers?
    def self.have_deskshare_events(events_xml)
      BigBlueButton.logger.debug('Checking if desktop sharing was used...')
      deskshare_events = events_xml.xpath('/recording/event[@module="Deskshare" or (@module="bbb-webrtc-sfu" and @eventname="StartWebRTCDesktopShareEvent")]')
      if deskshare_events.length > 0
        BigBlueButton.logger.debug('Deskshare events seen in recording')
        true
      else
        BigBlueButton.logger.debug('No deskshare events were seen in recording')
        false
      end
    end

    # Check whether any of the presentation features were used in the recording
    # This can be used to e.g. skip presentation processing or change the
    # layout of the final recording.
    # This should include things done before recording is started, since they
    # might be visible during the recording.
    def self.have_presentation_events(events_xml)
      BigBlueButton.logger.debug("Checking if presentation area was used...")
      pres_events = events_xml.xpath('/recording/event[@module="PRESENTATION" or @module="WHITEBOARD"]')
      seen_share_presentation = false
      pres_events.each do |event|
        case event['eventname']
        # The following events are considered to indicate that the presentation
        # area was actively used during the session.
        when 'AddShapeEvent', 'ModifyTextEvent', 'UndoShapeEvent',
            'ClearPageEvent', 'AddTldrawShapeEvent', 'DeleteTldrawShapeEvent'
        BigBlueButton.logger.debug("Seen a #{event['eventname']} event, presentation area used.")
          return true
        # We ignore the first SharePresentationEvent, since it's the default
        # presentation
        when 'SharePresentationEvent'
          if seen_share_presentation
            BigBlueButton.logger.debug("Have a non-default SharePresentation")
            return true
          else
            BigBlueButton.logger.debug("Skipping default SharePresentation")
            seen_share_presentation = true
          end
        # We ignore the 'GotoSlideEvent' for page 0 (first page)
        when 'GotoSlideEvent'
          slide = event.at_xpath('./slide').content.to_i
          if slide != 0
            BigBlueButton.logger.debug("Switched to slide #{slide}")
            return true
          end
          BigBlueButton.logger.debug("Ignoring GotoSlide with default slide #")
        end
      end
      BigBlueButton.logger.debug("No important presentation events found")
      return false
    end

    # Get the start timestamp for a recording segment with a given break
    # timestamp (end of segment timestamp). Pass nil to get the start timestamp
    # of the last segment in a recording.
    def self.get_segment_start_timestamp(events_xml, break_timestamp)
      chapter_breaks = events_xml.xpath('/recording/event[@module="PARTICIPANT" and @eventname="RecordChapterBreakEvent"]')

      # Locate the chapter break event for the end of this segment
      segment_i = chapter_breaks.length
      chapter_breaks.each_with_index do |event, i|
        timestamp = event.at_xpath('breakTimestamp').text.to_i
        if timestamp == break_timestamp
          segment_i = i
          break
        end
      end

      if segment_i > 0
        # Get the timestamp of the previous chapter break event
        event = chapter_breaks[segment_i - 1]
        return event.at_xpath('breakTimestamp').text.to_i
      else
        # This is the first (or only) segment, so return the timestamp of
        # recording start (first event)
        return BigBlueButton::Events.first_event_timestamp(events_xml)
      end
    end

    # Get the end timestamp for a recording segment with a given break
    # timestamp.
    # In most cases, the break timestamp *is* the recording segment end, but
    # for the last segment (which has no break timestamp), we return the
    # recording end timestamp (last event) instead.
    def self.get_segment_end_timestamp(events_xml, break_timestamp)
      if !break_timestamp.nil?
        return break_timestamp
      else
        return BigBlueButton::Events.last_event_timestamp(events_xml)
      end
    end

    # Version of the bbb server where it was recorded
    def self.bbb_version(events)
      recording = events.at_xpath('/recording')
      recording['bbb_version']
    end

    # Compare version numbers
    # Returns true if version is newer than requested version
    def self.bbb_version_compare(events, major, minor=nil, micro=nil)
      bbb_version = self.bbb_version(events)
      if bbb_version.nil?
        # BigBlueButton 0.81 or earler
        return false
      end

      # Split the version string
      match = /^(\d+)\.(\d+)\.(\d+)/.match(bbb_version)
      if !match
        raise "bbb_version #{bbb_version} is not in the correct format"
      end

      # Check major version mismatch
      if match[1].to_i > major
        return true
      end
      if match[1].to_i < major
        return false
      end

      # Check minor version mismatch
      if minor.nil?
        return true
      else
        if match[2].to_i > minor
          return true
        end
        if match[2].to_i < minor
          return false
        end
      end

      # Check micro version mismatch
      if micro.nil?
        return true
      else
        if match[3].to_i >= micro
          return true
        else
          return false
        end
      end
    end

    # Check if any screenshare files has audio
    def self.screenshare_has_audio?(events, deskshare_dir)
      events.xpath('/recording/event[@eventname="StartWebRTCDesktopShareEvent"]').each do |event|
        filename = event.at_xpath('filename').text
        filename = "#{deskshare_dir}/#{File.basename(filename)}"
        fileHasAudio = !BigBlueButton::EDL::Audio.audio_info(filename)[:audio].nil?
        if fileHasAudio
          return true
        end
      end
      return false
    end

    # Get a list of layout events (screenshare as content and presentation open)
    #
    # The returned events account for recording start/stop events and have timestamps relative to the start of the
    # recording. Only changes in state are included.
    #
    # @param events [Nokogiri::XML::Document] The parsed events.xml document
    # @param start_time [Integer] The recording segment start timestamp (ms)
    # @param end_time [Integer] The recording segment end timestamp (ms)
    # @return [Array<Hash>] An array of events, each with a timestamp and the changed layout state keys
    #   (:screenshareAsContent, :presentationIsOpen)
    def self.get_layout_events(events, start_time, end_time)
      layout_edl = BigBlueButton::Events.create_layout_edl(events)
      layout_edl = BigBlueButton::Events.edl_match_recording_marks_video(layout_edl, events, start_time, end_time)

      layout_edl.each_with_object([]) do |entry, layout_events|
        next unless entry[:conditions] &&
                    !entry[:conditions][:screenshare_as_content].nil? &&
                    !entry[:conditions][:presentation_is_open].nil?

        layout_events << {
          timestamp: entry[:timestamp],
          screenshareAsContent: entry[:conditions][:screenshare_as_content],
          presentationIsOpen: entry[:conditions][:presentation_is_open]
        }

      end
    end
  end
end
