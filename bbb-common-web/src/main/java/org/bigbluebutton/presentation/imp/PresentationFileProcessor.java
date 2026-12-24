package org.bigbluebutton.presentation.imp;

import com.amazonaws.services.s3.model.S3Object;
import com.google.gson.Gson;
import org.apache.commons.io.FilenameUtils;
import org.bigbluebutton.api.Util;
import org.bigbluebutton.api.domain.Meeting;
import org.bigbluebutton.api.service.ServiceUtils;
import org.bigbluebutton.presentation.*;
import org.bigbluebutton.presentation.messages.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

// Presentation files are processed using two separate thread pools.
// One thread pool handles the preparation of PDF and image documents
// for conversion along with the actual conversion of image documents.
// The second thread pool handles the conversion of PDF document pages.
// A PDF with multiple pages that take a long time to convert may saturate
// the second thread pool effectively blocking the upload of further PDF
// documents. There is a trade-off between converting multiple pages at once
// versus uploading multiple documents at once and BBB has chosen to convert
// pages more quickly at the expense of possibly not being able to upload
// multiple documents at once.

public class PresentationFileProcessor {
    private static Logger log = LoggerFactory.getLogger(PresentationFileProcessor.class);

    private boolean svgImagesRequired=true;
    private boolean generatePngs;
    private PageExtractor pageExtractor;

    private long bigPdfSize;
    private long maxBigPdfPageSize;

    private TextFileCreator textFileCreator;
    private SvgImageCreator svgImageCreator;
    private ThumbnailCreator thumbnailCreator;
    private PngCreator pngCreator;
    private SlidesGenerationProgressNotifier notifier;
    private PageCounterService counterService;
    private PresentationConversionCompletionService presentationConversionCompletionService;
    private ImageSlidesGenerationService imageSlidesGenerationService;
    private PdfSlidesGenerationService pdfSlidesGenerationService;
    private S3FileManager s3FileManager;
    private RejectedPresentationRegistry rejectedPresentations;

    private final ExecutorService executor;
    private final ExecutorService supervisor;
    private volatile boolean processPresentation = false;

    // Cache entries name their files by page id and carry a manifest; entries of the older form are never read.
    static final String CACHE_KEY_SUFFIX = ".v2.tar.gz";

    private BlockingQueue<UploadedPresentation> presentations = new LinkedBlockingQueue<UploadedPresentation>();

    public PresentationFileProcessor(int numConversionThreads) {
        executor = Executors.newFixedThreadPool(numConversionThreads);
        supervisor = Executors.newFixedThreadPool(2 * numConversionThreads);
    }

    public synchronized void process(UploadedPresentation pres) {
        if (pres.isDownloadable()) {
            processMakePresentationDownloadableMsg(pres);
        }

        String meetingId = pres.getMeetingId();
        Meeting meeting = ServiceUtils.findMeetingFromMeetingID(meetingId);
        if (meeting == null) {
            Map<String, Object> logData = new HashMap<String, Object>();
            logData.put("podId", pres.getPodId());
            logData.put("meetingId", meetingId);
            logData.put("presId", pres.getId());
            logData.put("filename", pres.getName());
            logData.put("logCode", "presentation_conversion_meeting_gone");
            logData.put("message", "Meeting ended before the presentation was processed. Skipping conversion.");
            Gson gson = new Gson();
            String logStr = gson.toJson(logData);
            log.warn(" --analytics-- data={}", logStr);
            return;
        }

        //Download presentation outputs from cache (if enabled)
        boolean restoredFromCache = false;
        try {
            pres.setUploadedFileHash(s3FileManager.generateHash(pres.getUploadedFile()));
            String remoteFileName = pres.getUploadedFileHash() + CACHE_KEY_SUFFIX;
            if(meeting.isPresentationConversionCacheEnabled() && s3FileManager.exists(remoteFileName)) {
                S3Object s3Object = s3FileManager.download(remoteFileName);
                File parentDir = new File(pres.getUploadedFile().getParent());
                List<String> pageIds = ConversionCacheRestore.restore(s3Object, parentDir);
                pres.adoptPageIds(pageIds);
                restoredFromCache = true;
                log.info("Presentation outputs restored from cache successfully for {}.", pres.getId());
            }
        } catch (Exception e) {
            log.error("Error while downloading presentations outputs from cache: {}", e.getMessage());
        }

        if (SupportedFileTypes.isPdfFile(pres.getFileType())) {
            boolean isNumberOfPagesOk = determineNumberOfPages(pres, meeting);
            if (!isNumberOfPagesOk) {
                return;
            }
            discardSpeakerNotesIfPageCountDiffers(pres);
        } else if (SupportedFileTypes.isImageFile(pres.getFileType())) {
            pres.setNumberOfPages(1);
        }

        if (!restoredFromCache) {
            pres.mintPageIds(pres.getNumberOfPages());
        }

        long maxConversionTime = pres.getMaxTotalConversionTime();
        processUploadedPresentation(pres);

        DocConversionStarted started = new DocConversionStarted(pres.getPodId(), pres.getId(), pres.getName(),
                pres.getTemporaryPresentationId(), maxConversionTime, pres.getMeetingId(), pres.getAuthzToken());
        notifier.sendDocConversionProgress(started);

    }

    // Notes are matched to PDF pages by position, so a partial set would be shown on the wrong slides.
    private void discardSpeakerNotesIfPageCountDiffers(UploadedPresentation pres) {
        File speakerNotesDir = new File(pres.getUploadedFile().getParentFile(), OfficeToPdfConversionService.SPEAKER_NOTES_DIRECTORY);
        File[] noteFiles = speakerNotesDir.listFiles((dir, name) -> name.matches("slide-\\d+\\.txt"));
        if (noteFiles != null && noteFiles.length != pres.getNumberOfPages()) {
            log.warn("Discarding speaker notes for meetingId={} presId={}: {} note files do not match PDF page count {}",
                    pres.getMeetingId(), pres.getId(), noteFiles.length, pres.getNumberOfPages());
            org.bigbluebutton.presentation.Util.deleteDirectory(speakerNotesDir);
        }
    }

    private void processMakePresentationDownloadableMsg(UploadedPresentation pres) {
        try {
            File presentationFileDir = pres.getUploadedFile().getParentFile();
            if (!pres.getFilenameConverted().equals("")) {
                String fileExtensionConverted = FilenameUtils.getExtension(pres.getFilenameConverted());
                Util.makePresentationDownloadable(presentationFileDir, pres.getId(), pres.isDownloadable(),
                        fileExtensionConverted);

            }
            String fileExtensionOriginal = FilenameUtils.getExtension(pres.getName());
            Util.makePresentationDownloadable(presentationFileDir, pres.getId(), pres.isDownloadable(),
                    fileExtensionOriginal);
        } catch (IOException e) {
            log.error("Failed to make presentation downloadable: {}", e);
        }
    }

    private void processUploadedPresentation(UploadedPresentation pres) {
        if (SupportedFileTypes.isPdfFile(pres.getFileType())) {
            pres.generateFilenameConverted("pdf");
            sendDocPageConversionStartedProgress(pres);
            PresentationConvertMessage msg = new PresentationConvertMessage(pres);
            presentationConversionCompletionService.handle(msg);
            executor.submit(() -> convertPages(pres));
        } else if (SupportedFileTypes.isImageFile(pres.getFileType())) {
            sendDocPageConversionStartedProgress(pres);
            Future<?> future = executor.submit(() -> imageSlidesGenerationService.generateSlides(pres));

            supervisor.submit(monitorPresentationConversion(
                    future,
                    pres,
                    null,
                    pres.getMaxPageConversionTime()
            ));
        }
    }

    private Runnable monitorPresentationConversion(
            Future<?> future,
            UploadedPresentation pres,
            PageToConvert page,
            long timeout
    ) {
        return () -> {
            boolean createBlanks = false;

            try {
                future.get(timeout, TimeUnit.SECONDS);
            } catch (ExecutionException e) {
                log.error("Presentation conversion failed to execute: {}", e.getMessage());
                createBlanks = true;
            } catch (InterruptedException e) {
                log.error("Supervising thread interrupted: {}", e.getMessage());
            } catch (TimeoutException e) {
                log.error("Presentation conversion failed to convert in {} seconds", timeout);

                boolean success = future.cancel(true);
                if (!success) {
                    log.warn("Failed to cancel conversion task");
                }

                createBlanks = true;
            } catch (CancellationException e) {
                log.warn("Presentation conversion cancelled: {}", e.getMessage());
                createBlanks = true;
            }

            if (page != null && stopIfTimedOut(pres, page)) return;

            if (SupportedFileTypes.isPdfFile(pres.getFileType()) && page != null) {
                if (createBlanks) page.createBlanks();

                PageConvertProgressMessage msg = new PageConvertProgressMessage(
                        page.getPageNumber(),
                        page.getPresId(),
                        page.getMeetingId(),
                        new ArrayList<>()
                );

                pdfSlidesGenerationService.sendMessage(msg);
            } else if (SupportedFileTypes.isImageFile(pres.getFileType())) {
                if (createBlanks) imageSlidesGenerationService.createBlanks(pres);
                notifier.sendConversionUpdateMessage(1, pres, 1);
                notifier.sendConversionCompletedMessage(pres);
            }
        };
    }

    // A page that exhausted its attempts fails the whole presentation: report it once, skip the pages
    // still queued, and stop tracking the presentation so that it is not reported as completed.
    private boolean stopIfTimedOut(UploadedPresentation pres, PageToConvert page) {
        if (page.getMessageErrorInConversion() != null && page.stopConversion()) {
            log.error(page.getMessageErrorInConversion());
            notifier.sendUploadFileTimedout(pres, page.getPageNumber());
            presentationConversionCompletionService.handle(
                    new PresentationConversionDiscardMessage(pres.getId(), pres.getMeetingId()));
        }
        return page.isConversionStopped();
    }

    // Every page is rendered straight from the uploaded PDF, and its own PDF is made by the same task.
    // Extracting the pages here, one after another, took longer than the conversion itself.
    void convertPages(UploadedPresentation pres) {
        // Shared by the pages of this presentation: set when one of them times out, to stop the others
        AtomicBoolean conversionStopped = new AtomicBoolean(false);

        for (int page = 1; page <= pres.getNumberOfPages(); page++) {
            // bbb-apps-akka refused this presentation; schedule no more pages for it.
            if (rejectedPresentations != null && rejectedPresentations.isRejected(pres.getMeetingId(), pres.getId())) {
                log.info("Stopping conversion of rejected presentation [{}] in meeting [{}] at page {}",
                        pres.getId(), pres.getMeetingId(), page);
                presentationConversionCompletionService.handle(
                        new PresentationConversionDiscardMessage(pres.getId(), pres.getMeetingId()));
                break;
            }

            PageToConvert pageToConvert = new PageToConvert(
                    pres,
                    page,
                    pres.getUploadedFile(),
                    svgImagesRequired,
                    generatePngs,
                    false,
                    textFileCreator,
                    svgImageCreator,
                    thumbnailCreator,
                    pngCreator,
                    notifier
            );
            pageToConvert.setConversionStopped(conversionStopped);
            pageToConvert.setPagePdfCreator(() -> createPagePdf(pres, pageToConvert.getPageNumber()));

            Future<?> future = pdfSlidesGenerationService.process(pageToConvert);

            supervisor.submit(monitorPresentationConversion(
                    future,
                    pres,
                    pageToConvert,
                    pres.getMaxPageConversionTime()
            ));
        }
    }

    // Keeps the PDF of a page as pages/page-<pageId>.pdf, downscaled when big. A page restored from the
    // conversion cache already has it. The slide does not depend on it, so a failure here only logs.
    private void createPagePdf(UploadedPresentation pres, int page) {
        File pageFile = PageArtifacts.Type.PDF.file(pres.getUploadedFile().getParentFile(), pres.pageId(page));
        if (pageFile.exists()) return;

        File extractedPageFile = extractPage(pres, page);
        File downscaledPageFile = null;
        if (extractedPageFile.length() > maxBigPdfPageSize) {
            downscaledPageFile = downscalePage(pres, extractedPageFile, page);
        }

        try {
            // Pages run in parallel, so another one may be creating the directory
            Files.createDirectories(pageFile.getParentFile().toPath());
            File source = downscaledPageFile != null ? downscaledPageFile : extractedPageFile;
            Files.move(source.toPath(), pageFile.toPath());
            if (downscaledPageFile != null) Files.deleteIfExists(extractedPageFile.toPath());
        } catch (IOException e) {
            log.error("Failed to keep the PDF of page {} of presentation [{}] in meeting [{}]",
                    page, pres.getId(), pres.getMeetingId(), e);
        }
    }

    private File downscalePage(UploadedPresentation pres, File filePage, int pageNum) {
        String presDir = pres.getUploadedFile().getParent();
        File tempPage = new File(presDir + "/downscaled" + "-" + pageNum + ".pdf");
        PdfPageDownscaler downscaler = new PdfPageDownscaler();
        boolean success = downscaler.downscale(filePage, tempPage);
        if (tempPage.exists() && success) {
            return tempPage;
        }

        log.warn("Failed to downscale [{}]", filePage);
        return null;
    }

    private File extractPage(UploadedPresentation pres, int page) {
        String presDir = pres.getUploadedFile().getParent();

        File tempPage = new File(presDir + "/extracted" + "-" + page + ".pdf");
        pageExtractor.extractPage(pres.getUploadedFile(), tempPage, page);

        return tempPage;
    }

    private boolean determineNumberOfPages(UploadedPresentation pres, Meeting meeting) {
        try {
            counterService.determineNumberOfPages(pres, meeting.getMaxNumPages());
            return true;
        } catch (CountingPageException e) {
            sendFailedToCountPageMessage(e, pres);
        }
        return false;
    }

    private void sendDocPageConversionStartedProgress(UploadedPresentation pres) {
        Map<String, Object> logData = new HashMap<String, Object>();

        logData.put("podId", pres.getPodId());
        logData.put("meetingId", pres.getMeetingId());
        logData.put("presId", pres.getId());
        logData.put("filename", pres.getName());
        logData.put("num_pages", pres.getNumberOfPages());
        logData.put("authzToken", pres.getAuthzToken());
        logData.put("logCode", "presentation_conversion_num_pages");
        logData.put("message", "Presentation conversion number of pages.");

        Gson gson = new Gson();
        String logStr = gson.toJson(logData);
        log.info(" --analytics-- data={}", logStr);

        DocPageConversionStarted progress = new DocPageConversionStarted(
                pres.getPodId(),
                pres.getMeetingId(),
                pres.getId(),
                pres.getName(),
                pres.getFilenameConverted(),
                pres.getAuthzToken(),
                pres.isDownloadable(),
                pres.isRemovable(),
                pres.isCurrent(),
                pres.isDefaultPresentation(),
                pres.getNumberOfPages(),
                pres.isSystemUpload());
        notifier.sendDocConversionProgress(progress);
    }

    private void sendFailedToCountPageMessage(CountingPageException e, UploadedPresentation pres) {
        ConversionUpdateMessage.MessageBuilder builder = new ConversionUpdateMessage.MessageBuilder(pres);

        if (e.getExceptionType() == CountingPageException.ExceptionType.PAGE_COUNT_EXCEPTION) {
            builder.messageKey(ConversionMessageConstants.PAGE_COUNT_FAILED_KEY);

            Map<String, Object> logData = new HashMap<>();
            logData.put("podId", pres.getPodId());
            logData.put("meetingId", pres.getMeetingId());
            logData.put("presId", pres.getId());
            logData.put("filename", pres.getName());
            logData.put("logCode", "determine_num_pages_failed");
            logData.put("message", "Failed to determine number of pages.");
            Gson gson = new Gson();
            String logStr = gson.toJson(logData);
            log.error(" --analytics-- data={}", logStr, e);

            DocPageCountFailed progress = new DocPageCountFailed(pres.getPodId(), pres.getMeetingId(),
                    pres.getId(), pres.getId(),
                    pres.getName(), "notUsedYet", "notUsedYet",
                    pres.isDownloadable(), pres.isRemovable(), ConversionMessageConstants.PAGE_COUNT_FAILED_KEY,
                    pres.getTemporaryPresentationId());

            notifier.sendDocConversionProgress(progress);

        } else if (e.getExceptionType() == CountingPageException.ExceptionType.PAGE_EXCEEDED_EXCEPTION) {
            builder.numberOfPages(e.getPageCount());
            builder.maxNumberPages(e.getMaxNumberOfPages());
            builder.messageKey(ConversionMessageConstants.PAGE_COUNT_EXCEEDED_KEY);

            Map<String, Object> logData = new HashMap<String, Object>();
            logData.put("podId", pres.getPodId());
            logData.put("meetingId", pres.getMeetingId());
            logData.put("presId", pres.getId());
            logData.put("filename", pres.getName());
            logData.put("pageCount", e.getPageCount());
            logData.put("maxNumPages", e.getMaxNumberOfPages());
            logData.put("logCode", "num_pages_exceeded");
            logData.put("message", "Number of pages exceeded.");
            Gson gson = new Gson();
            String logStr = gson.toJson(logData);
            log.warn(" --analytics-- data={}", logStr);

            DocPageCountExceeded progress = new DocPageCountExceeded(pres.getPodId(), pres.getMeetingId(),
                    pres.getId(), pres.getId(),
                    pres.getName(), "notUsedYet", "notUsedYet",
                    pres.isDownloadable(), pres.isRemovable(), ConversionMessageConstants.PAGE_COUNT_EXCEEDED_KEY,
                    e.getPageCount(), e.getMaxNumberOfPages(), pres.getTemporaryPresentationId());

            notifier.sendDocConversionProgress(progress);
        }
    }

    public void start() {
        log.info("Ready to process presentation files!");

        try {
            processPresentation = true;

            Runnable messageProcessor = new Runnable() {
                public void run() {
                    while (processPresentation) {
                        try {
                            UploadedPresentation pres = presentations.take();
                            processUploadedPresentation(pres);
                        } catch (InterruptedException e) {
                            log.warn("Error while taking presentation file from queue.");
                        }
                    }
                }
            };
            executor.submit(messageProcessor);
        } catch (Exception e) {
            log.error("Error processing presentation file:", e);
        }
    }

    public void stop() {
        processPresentation = false;
    }

    public void setSlidesGenerationProgressNotifier(SlidesGenerationProgressNotifier notifier) {
        this.notifier = notifier;
    }

    public void setCounterService(PageCounterService counterService) {
        this.counterService = counterService;
    }

    public void setPageExtractor(PageExtractor extractor) {
        this.pageExtractor = extractor;
    }

    public void setGeneratePngs(boolean generatePngs) {
        this.generatePngs = generatePngs;
    }

    public void setBigPdfSize(long bigPdfSize) {
        this.bigPdfSize = bigPdfSize;
    }

    public void setMaxBigPdfPageSize(long maxBigPdfPageSize) {
        this.maxBigPdfPageSize = maxBigPdfPageSize;
    }

    public void setSvgImagesRequired(boolean svgImagesRequired) {
        this.svgImagesRequired = svgImagesRequired;
    }

    public void setThumbnailCreator(ThumbnailCreator thumbnailCreator) {
        this.thumbnailCreator = thumbnailCreator;
    }

    public void setPngCreator(PngCreator pngCreator) {
        this.pngCreator = pngCreator;
    }

    public void setTextFileCreator(TextFileCreator textFileCreator) {
        this.textFileCreator = textFileCreator;
    }

    public void setSvgImageCreator(SvgImageCreator svgImageCreator) {
        this.svgImageCreator = svgImageCreator;
    }

    public void setImageSlidesGenerationService(ImageSlidesGenerationService s) {
        imageSlidesGenerationService = s;
    }

    public void setPresentationConversionCompletionService(PresentationConversionCompletionService s) {
        this.presentationConversionCompletionService = s;
    }

    public void setPdfSlidesGenerationService(PdfSlidesGenerationService s) {
        this.pdfSlidesGenerationService = s;
    }

    public void setRejectedPresentationRegistry(RejectedPresentationRegistry rejectedPresentations) {
        this.rejectedPresentations = rejectedPresentations;
    }

    public void setS3FileManager(S3FileManager s3FileManager) {
        this.s3FileManager = s3FileManager;
    }
}
