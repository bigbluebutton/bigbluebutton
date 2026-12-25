# frozen_string_literal: true

require 'minitest/autorun'
require 'recordandplayback/file_uploads'

class FileUploadImageShapeTest < Minitest::Test
  SOURCE = '/bigbluebutton/fileUpload/meeting-123/0f8fad5b-d9cb-469f-a165-70867728950e.png'

  def test_rewrites_image_source_without_mutating_input
    shape = {
      'type' => 'image',
      'meta' => {'bbbImageSrc' => SOURCE},
      'props' => {'w' => 320, 'h' => 200}
    }

    result = BigBlueButton::FileUploads.publish_image_shape(shape, '/presentation/record-id/file-uploads/')

    assert_equal SOURCE, shape.dig('meta', 'bbbImageSrc')
    assert_equal '/presentation/record-id/file-uploads/0f8fad5b-d9cb-469f-a165-70867728950e.png',
                 result.dig('meta', 'bbbImageSrc')
  end

  def test_ignores_non_image_and_invalid_sources
    text = {'type' => 'text', 'meta' => {'bbbImageSrc' => SOURCE}}
    invalid = {'type' => 'image', 'meta' => {'bbbImageSrc' => 'https://example.test/image.png'}}

    assert_equal text, BigBlueButton::FileUploads.publish_image_shape(text, '/presentation/r/file-uploads/')
    assert_equal invalid, BigBlueButton::FileUploads.publish_image_shape(invalid, '/presentation/r/file-uploads/')
  end
end
