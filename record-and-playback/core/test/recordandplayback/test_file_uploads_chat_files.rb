# frozen_string_literal: true

require 'minitest/autorun'

require 'recordandplayback'

class TestFileUploadsChatFiles < Minitest::Test
  MEETING_ID = 'meeting-123'

  def test_chat_file_attachments_render_download_links
    cases = [
      ['0f8fad5b-d9cb-469f-a165-70867728950e.pdf', 'report "final".pdf'],
      ['1f8fad5b-d9cb-469f-a165-70867728950e.docx', 'review <copy>.docx'],
      ['2f8fad5b-d9cb-469f-a165-70867728950e.gz', 'source & assets.tar.gz'],
    ]

    cases.each do |stored_name, display_name|
      html = BigBlueButton::FileUploads.chat_attachment_html(
        {
          'url' => "/bigbluebutton/fileUpload/#{MEETING_ID}/#{stored_name}",
          'name' => display_name,
        },
        'file-uploads/'
      )
      escaped_name = CGI.escapeHTML(display_name)

      assert_equal(
        "<a href=\"file-uploads/#{stored_name}\" download=\"#{escaped_name}\" " \
          "target=\"_blank\" rel=\"noopener\">#{escaped_name}</a>",
        html
      )
    end
  end
end
