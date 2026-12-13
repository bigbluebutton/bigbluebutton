# frozen_string_literal: true

# BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
#
# Copyright (c) 2026 BigBlueButton Inc. and by respective authors (see below).
#
# This program is free software; you can redistribute it and/or modify it under
# the terms of the GNU Lesser General Public License as published by the Free
# Software Foundation; either version 3.0 of the License, or (at your option)
# any later version.
#
# BigBlueButton is distributed in the hope that it will be useful, but WITHOUT
# ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
# FOR A PARTICULAR PURPOSE. See the GNU Lesser General Public License for more
# details.
#
# You should have received a copy of the GNU Lesser General Public License along
# with BigBlueButton; if not, see <http://www.gnu.org/licenses/>.

module BigBlueButton
  # Locates the Learning Analytics Dashboard data that bbb-web wrote for a
  # meeting, so the archive step can copy it into the recording.
  module LearningDashboard
    DATA_DIR = '/var/bigbluebutton/learning-dashboard'

    # Path of the dashboard JSON of this session, or nil when it has none.
    # Match this session's directory only. Every session of an external
    # meeting ID shares the sha1 prefix, so a prefix match can pick another
    # session's data.
    def self.data_file(meeting_id, data_dir = DATA_DIR)
      Dir["#{data_dir}/#{meeting_id}/*/learning_dashboard_data.json"].first
    end
  end
end
