import fs from 'node:fs';
import path from 'node:path';
import {Shape} from './Shape.js';
import {IMAGE_EXTENSIONS} from '../lib/utils/file-upload-url.js';

const MIME_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/** Renders an uploaded whiteboard image. */
export class ImageShape extends Shape {
  /**
   * @param {Object} annotation image annotation
   * @param {string} uploadsDirectory collected image directory
   */
  constructor(annotation, uploadsDirectory) {
    super(annotation);
    this.width = this.props?.w ?? 0;
    this.height = this.props?.h ?? 0;
    this.source = annotation?.meta?.bbbImageSrc;
    this.uploadsDirectory = uploadsDirectory;
  }

  /** @return {?string} embedded image data URL */
  dataUrl() {
    if (!this.source) return null;
    const filename = path.basename(this.source);
    const extension = path.extname(filename).slice(1);
    if (!IMAGE_EXTENSIONS.has(extension)) return null;
    const file = path.join(this.uploadsDirectory, filename);
    try {
      const data = fs.readFileSync(file).toString('base64');
      return `data:${MIME_TYPES[extension]};base64,${data}`;
    } catch {
      return null;
    }
  }

  /** @return {Promise<Object>} SVG group */
  async draw() {
    const dataUrl = this.dataUrl();
    if (dataUrl) this.shapeGroup.image(dataUrl).size(this.width, this.height);
    return this.shapeGroup;
  }
}
