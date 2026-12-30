# frozen_string_literal: true

require 'minitest/autorun'

require 'recordandplayback'

class TestFileUploadsChat < Minitest::Test
  MEETING_ID = 'meeting-123'
  IMAGE_NAME = '0f8fad5b-d9cb-469f-a165-70867728950e.png'
  FILE_NAME = '1f8fad5b-d9cb-469f-a165-70867728950e.pdf'
  IMAGE_URL = "/bigbluebutton/fileUpload/#{MEETING_ID}/#{IMAGE_NAME}"
  FILE_URL = "/bigbluebutton/fileUpload/#{MEETING_ID}/#{FILE_NAME}"

  def test_chat_attachment_html_renders_an_image
    html = BigBlueButton::FileUploads.chat_attachment_html(
      { 'url' => IMAGE_URL, 'name' => 'photo <one>.png' },
      '/presentation/record-id/file-uploads/'
    )

    assert_equal '<img src="/presentation/record-id/file-uploads/0f8fad5b-d9cb-469f-a165-70867728950e.png" alt="photo &lt;one&gt;.png" />', html
  end

  def test_chat_attachment_html_renders_a_download_link
    html = BigBlueButton::FileUploads.chat_attachment_html(
      { 'url' => FILE_URL, 'name' => 'report "final".pdf' },
      'file-uploads/'
    )

    assert_equal '<a href="file-uploads/1f8fad5b-d9cb-469f-a165-70867728950e.pdf" download="report &quot;final&quot;.pdf" target="_blank" rel="noopener">report &quot;final&quot;.pdf</a>', html
  end

  def test_chat_attachment_html_rejects_a_non_upload_path
    assert_nil BigBlueButton::FileUploads.chat_attachment_html(
      { 'url' => 'https://example.test/image.png', 'name' => 'image.png' },
      'file-uploads/'
    )
  end

  def test_chat_attachments_html_keeps_order_and_places_text_last
    attachments = [
      { 'url' => IMAGE_URL, 'name' => 'one.png' },
      { 'url' => IMAGE_URL.sub(IMAGE_NAME, '2f8fad5b-d9cb-469f-a165-70867728950e.jpg'), 'name' => 'two.jpg' },
      { 'url' => FILE_URL, 'name' => 'report.pdf' },
    ]

    html = BigBlueButton::FileUploads.chat_message_html(attachments, 'message text', 'file-uploads/')

    assert_match(/one\.png.*<br \/>.*two\.jpg.*<br \/>.*report\.pdf.*<br \/>message text/, html)
  end

  def test_chat_attachments_html_has_no_trailing_break_without_text
    html = BigBlueButton::FileUploads.chat_message_html(
      [{ 'url' => IMAGE_URL, 'name' => 'one.png' }],
      '',
      'file-uploads/'
    )

    refute html.end_with?('<br />')
  end
end
