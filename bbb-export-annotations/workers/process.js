import Logger from '../lib/utils/logger.js';
import fs from 'fs';
import {createSVGWindow} from 'svgdom';
import {SVG as svgCanvas, registerWindow} from '@svgdotjs/svg.js';
import cp from 'child_process';
import WorkerStarter from '../lib/utils/worker-starter.js';
import {isBlankSlide, rasterizeSlideBackground,
  rasterizeSlideBackgroundFromPdf,
  slideRasterSize} from '../lib/utils/slide-background.js';
import {workerData} from 'worker_threads';
import path from 'path';
import sanitize from 'sanitize-filename';
import redis from 'redis';
import {PresAnnStatusMsg} from '../lib/utils/message-builder.js';
import config from '../lib/utils/config.js';
import {renderElementsToSvg} from '../lib/excalidraw-svg/index.js';

const jobId = workerData.jobId;
const logger = new Logger('presAnn Process Worker');

logger.info('Processing PDF for job ' + jobId);

const dropbox = path.join(config.shared.presAnnDropboxDir, jobId);
const job = fs.readFileSync(path.join(dropbox, 'job'));
const exportJob = JSON.parse(job);
const statusUpdate = new PresAnnStatusMsg(exportJob,
    PresAnnStatusMsg.EXPORT_STATUSES.PROCESSING);

/**
 * Converts measured points to pixels, using the predefined points-per-inch
 * and pixels-per-inch ratios from the configuration.
 *
 * @function toPx
 * @param {number} pt - The measurement in points to be converted.
 * @return {number} The converted measurement in pixels.
 */
function toPx(pt) {
  return (pt / config.process.pointsPerInch) * config.process.pixelsPerInch;
}


/**
 * Returns the MIME type for a supported slide background format.
 *
 * @param {string} backgroundFormat - The slide background file extension.
 * @return {string} The MIME type for the background image.
 */
function getBackgroundMimeType(backgroundFormat) {
  switch (backgroundFormat) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Builds a data URI for a slide background.
 *
 * Embedding the background avoids CairoSVG external file access restrictions,
 * while keeping the conversion compatible with older CairoSVG versions.
 *
 * @param {string} backgroundFile - Absolute path to the background file.
 * @param {string} backgroundFormat - The slide background file extension.
 * @return {string} A data URI containing the background image.
 */
function getBackgroundDataURI(backgroundFile, backgroundFormat) {
  const mimeType = getBackgroundMimeType(backgroundFormat);
  const backgroundData = fs.readFileSync(backgroundFile).toString('base64');

  return `data:${mimeType};base64,${backgroundData}`;
}

/**
 * Processes presentation slides and associated annotations into
 * a single PDF file.
 * @async
 * @function processPresentationAnnotations
 * @return {Promise<void>} A promise that resolves when the process is complete.
 */
async function processPresentationAnnotations() {
  const client = redis.createClient({
    password: config.redis.password,
    socket: {
      host: config.redis.host,
      port: config.redis.port,
    },
  });

  await client.connect();

  client.on('error', (err) => logger.info('Redis Client Error', err));

  // Get the annotations
  const annotations = fs.readFileSync(path.join(dropbox, 'whiteboard'));
  const whiteboardJSON = JSON.parse(annotations);
  const pages = JSON.parse(whiteboardJSON.pages);
  const ghostScriptInput = [];

  for (const currentSlide of pages) {
    const bgImagePath = path.join(dropbox, `slide${currentSlide.page}`);
    const svgBackgroundSlide = path.join(
        exportJob.presLocation,
        'svgs',
        `slide${currentSlide.page}.svg`);

    let backgroundFormat = '';
    if (fs.existsSync(`${bgImagePath}.png`)) {
      backgroundFormat = 'png';
    } else if (fs.existsSync(`${bgImagePath}.jpg`)) {
      backgroundFormat = 'jpg';
    } else if (fs.existsSync(`${bgImagePath}.jpeg`)) {
      backgroundFormat = 'jpeg';
    } else if (fs.existsSync(svgBackgroundSlide)) {
      backgroundFormat = 'svg';
    } else {
      logger.error(
          `Skipping slide ${currentSlide.page} (${jobId}): unknown extension`,
      );
      continue;
    }

    // The slide's width and height, in the whiteboard's coordinates
    const slideWidth = currentSlide.width;
    const slideHeight = currentSlide.height;

    if (!slideWidth || !slideHeight) {
      logger.error(
          `Skipping slide ${currentSlide.page} (${jobId}): unknown dimensions`,
      );
      continue;
    }

    const maxImageWidth = config.process.maxImageWidth;
    const maxImageHeight = config.process.maxImageHeight;

    const ratio = Math.min(maxImageWidth / slideWidth,
        maxImageHeight / slideHeight);
    const scaledWidth = slideWidth * ratio;
    const scaledHeight = slideHeight * ratio;

    // Create a window with a document and an SVG root node
    const window = createSVGWindow();
    const document = window.document;

    // Register window and document
    registerWindow(window, document);

    // Create the canvas (root SVG element)
    const canvas = svgCanvas(document.documentElement)
        .size(scaledWidth, scaledHeight)
        .attr({
          'xmlns': 'http://www.w3.org/2000/svg',
          'xmlns:xlink': 'http://www.w3.org/1999/xlink',
        });

    // The background slide is composited into the annotated SVG as an <image>
    // sized to the canvas. When the background is itself an SVG, CairoSVG only
    // rescales it to that box if it is resolution-independent; slides carrying
    // absolute units (e.g. width="720pt") keep their intrinsic size and render
    // cropped into the top-left corner (issue #25303). Rasterizing the slide to
    // a PNG first sidesteps this: a raster image always scales to the <image>
    // box. The helper ensures the slide has a viewBox (so slides missing one
    // still fill the raster) and renders at the same resolution as the final
    // SVG->PDF pass (toPx of the slide dims) so the background stays sharp.
    let backgroundSlide = `${bgImagePath}.${backgroundFormat}`;
    let backgroundSlideFormat = backgroundFormat;

    if (backgroundFormat === 'svg') {
      const backgroundPng = `${bgImagePath}-bg.png`;
      const sourcePdf = path.join(
          exportJob.presLocation, `${exportJob.presId}.pdf`);
      const rasterizeTimeoutMs =
        (config.process.rasterizeTimeoutSeconds || 60) * 1000;
      let rasterized = false;

      // Render the page from the presentation PDF. CairoSVG cannot reproduce
      // the soft masks the slide SVG carries and exports masked text as solid
      // bars; poppler composites them natively. See
      // rasterizeSlideBackgroundFromPdf for the mechanism.
      //
      // The collector only collects svg backgrounds for presentations that
      // have this PDF (it aborts the job otherwise), so this is the normal
      // path. The check keeps the SVG renderer as a fallback should the file
      // disappear between collection and processing.
      //
      // Slides bbb-web blanked out are rendered from the (blank) SVG instead,
      // so the export keeps showing what the meeting showed.
      const blankSlide = isBlankSlide(
          svgBackgroundSlide, config.shared.blankSvg);

      if (!blankSlide && fs.existsSync(sourcePdf)) {
        try {
          // Sizing reads the slide SVG, so it belongs inside the guarded
          // block: an unreadable slide degrades to the fallback rather than
          // failing the whole job.
          const rasterSize = slideRasterSize(
              svgBackgroundSlide, toPx(slideWidth), toPx(slideHeight));

          backgroundSlide = rasterizeSlideBackgroundFromPdf(
              sourcePdf,
              currentSlide.page,
              backgroundPng,
              {...rasterSize,
                pdftocairo: config.shared.pdftocairo,
                timeout: rasterizeTimeoutMs});
          backgroundSlideFormat = 'png';
          rasterized = true;
        } catch (error) {
          // logger.warn only prints at debug/trace, and this means the
          // export falls back to a renderer that loses soft masks - the
          // operator needs to see it at the default level.
          logger.error(`Rasterizing slide ${currentSlide.page} from the ` +
            `PDF failed for job ${jobId}, falling back to the slide SVG; ` +
            `soft-masked content may be corrupted: ${error.message}`);
        }
      }

      if (!rasterized) {
        try {
          // Rasterize the same SVG we validated above (svgBackgroundSlide),
          // not the dropbox copy, so it is clear which file feeds the raster.
          backgroundSlide = rasterizeSlideBackground(
              svgBackgroundSlide,
              backgroundPng,
              {
                width: toPx(slideWidth),
                height: toPx(slideHeight),
                cairosvg: config.shared.cairosvg,
                unsafe: config.process.cairoSVGUnsafeFlag,
              });
          backgroundSlideFormat = 'png';
        } catch (error) {
          logger.error(`Rasterizing slide ${currentSlide.page} ` +
            `failed for job ${jobId}: ${error.message}`);
          statusUpdate.setError();
        }
      }
    }

    const backgroundDataURI = getBackgroundDataURI(
        backgroundSlide, backgroundSlideFormat);

    // Add the image element
    canvas
        .image(backgroundDataURI)
        .size(scaledWidth, scaledHeight);

    // Add a group element with class 'wb' for the drawings
    canvas.group().attr({class: 'wb'});

    // 4. Overlay the drawings onto the slide. The Excalidraw elements are
    // rendered to markup by bbb-excalidraw-svg and go into the group as they
    // are.
    const drawings = await renderElementsToSvg(currentSlide.annotations);
    const svg = canvas.svg().replace('<g class="wb"></g>',
        () => `<g class="wb">${drawings}</g>`);

    // Write annotated SVG file
    const SVGfile = path.join(dropbox,
        `annotated-slide${currentSlide.page}.svg`);
    const PDFfile = path.join(dropbox,
        `annotated-slide${currentSlide.page}.pdf`);

    fs.writeFileSync(SVGfile, svg, function(err) {
      if (err) {
        return logger.error(err);
      }
    });

    /**
     * Constructs the command arguments for converting an annotated slide from
     * SVG to PDF format.
     *
     * `cairoSVGUnsafeFlag` should be enabled (true) for CairoSVG
     * versions >= 2.7.0 to allow external resources, such as presentation
     * slides, to be loaded.
     *
     * @const {string[]} convertAnnotatedSlide - The command arguments for the
     * conversion process.
     */
    const convertAnnotatedSlide = [
      SVGfile,
      '--output-width', toPx(slideWidth),
      '--output-height', toPx(slideHeight),
      ...(config.process.cairoSVGUnsafeFlag ? ['-u'] : []),
      '-o', PDFfile,
    ];

    try {
      cp.spawnSync(config.shared.cairosvg,
          convertAnnotatedSlide, {shell: false});
    } catch (error) {
      logger.error(`Processing slide ${currentSlide.page}
        failed for job ${jobId}: ${error.message}`);
      statusUpdate.setError();
    }

    await client.publish(config.redis.channels.publish,
        statusUpdate.build(currentSlide.page));
    ghostScriptInput.push(PDFfile);
  }

  const outputDir = path.join(exportJob.presLocation, 'pdfs', jobId);

  // Create PDF output directory if it doesn't exist
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, {recursive: true});
  }

  const serverFilename = exportJob.serverSideFilename.replace(/\s/g, '_');
  const sanitizedServerFilename = sanitize(serverFilename);
  const serverFilenameWithExtension = `${sanitizedServerFilename}.pdf`;
  const mergePDFs = [
    '-dNOPAUSE',
    '-dAutoRotatePages=/None',
    '-sDEVICE=pdfwrite',
    `-sOUTPUTFILE=${path.join(outputDir, serverFilenameWithExtension)}`,
    '-dBATCH'].concat(ghostScriptInput);

  // Resulting PDF file is stored in the presentation dir
  const outputFile = path.join(outputDir, serverFilenameWithExtension);
  const result = cp.spawnSync(config.shared.ghostscript, mergePDFs,
      {shell: false});

  if (result.error || result.status !== 0 || !fs.existsSync(outputFile)) {
    const errorMessage = result.error?.message ||
      result.stderr?.toString() ||
      `GhostScript exited with status ${result.status}`;
    statusUpdate.setError();
    await client.publish(config.redis.channels.publish,
        statusUpdate.build());
    await client.disconnect();
    return logger.error(`GhostScript failed to merge PDFs in job ${jobId}: ` +
      errorMessage);
  }

  // Launch Notifier Worker depending on job type
  logger.info('Saved PDF at ', outputFile);

  const notifier = new WorkerStarter({
    jobType: exportJob.jobType, jobId,
    serverSideFilename: serverFilenameWithExtension,
    filename: exportJob.filename});

  notifier.notify();
  await client.disconnect();
}

processPresentationAnnotations();
