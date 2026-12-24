package org.bigbluebutton.presentation.imp

import java.io.File
import java.nio.file.Files
import java.util.ArrayList
import java.util.concurrent.{ ConcurrentLinkedQueue, CountDownLatch, TimeUnit, TimeoutException }

import scala.jdk.CollectionConverters._

import org.bigbluebutton.api.util.UnitSpec
import org.bigbluebutton.presentation._
import org.bigbluebutton.presentation.messages._

/**
 * All pages of a PDF are queued at once, so a page that times out is only noticed after the
 * others were scheduled. These cases check that it still fails the presentation, exactly once.
 */
class PageTimeoutTest extends UnitSpec {

  // Ghostscript rejects it, so that downscaling fails with or without gs installed
  private def text(page: Int): Array[Byte] = s"page $page is not a PDF".getBytes("UTF-8")

  private class Fixture(pages: Int, timeoutOn: Set[Int], maxPageSize: Long = Long.MaxValue) {
    val sources = new ConcurrentLinkedQueue[File]()
    val converted = new ConcurrentLinkedQueue[Int]()
    val blanks = new ConcurrentLinkedQueue[Int]()
    val timedOut = new ConcurrentLinkedQueue[Int]()
    val completion = new ConcurrentLinkedQueue[IPresentationCompletionMessage]()
    private val allQueued = new CountDownLatch(1)

    private val notifier = new SlidesGenerationProgressNotifier {
      override def sendUploadFileTimedout(pres: UploadedPresentation, page: Int): Unit = timedOut.add(page)
    }
    private val completionService = new PresentationConversionCompletionService {
      override def handle(msg: IPresentationCompletionMessage): Unit = completion.add(msg)
    }
    private val thumbs = new ThumbnailCreator {
      def createThumbnail(p: UploadedPresentation, page: Int, f: File, blank: Boolean): Boolean = {
        if (blank) blanks.add(page)
        allQueued.await(5, TimeUnit.SECONDS)
        sources.add(f)
      }
      def createBlank(p: UploadedPresentation, page: Int): Unit = ()
    }
    private val texts = new TextFileCreator {
      def createTextFile(p: UploadedPresentation, page: Int, blank: Boolean): Boolean = true
      def createBlank(p: UploadedPresentation, page: Int): Unit = ()
    }
    private val svgs = new SvgImageCreator {
      def createSvgImage(p: UploadedPresentation, page: Int, blank: Boolean): Boolean = {
        if (timeoutOn(page)) throw new TimeoutException("page " + page)
        Thread.sleep(20)
        converted.add(page)
      }
      def createBlank(p: UploadedPresentation, page: Int): Unit = ()
    }

    val dir: File = Files.createTempDirectory("pres").toFile
    val pdf = new File(dir, "deck.pdf")
    Files.write(pdf.toPath, Array[Byte](1))
    val pres = new UploadedPresentation("pod", "meeting", "pres", "tmp", "deck.pdf", "http://base", false,
      "authz", false, new ArrayList[String](), false)
    pres.mintPageIds(pages)
    pres.setUploadedFile(pdf)
    pres.setFileType("pdf")
    pres.setNumberOfPages(pages)
    pres.setMaxPageConversionTime(10)

    private val pageService = new PdfSlidesGenerationService(2)
    pageService.setPresentationConversionCompletionService(completionService)
    private val processor = new PresentationFileProcessor(2)
    processor.setSlidesGenerationProgressNotifier(notifier)
    processor.setPresentationConversionCompletionService(completionService)
    processor.setPdfSlidesGenerationService(pageService)
    processor.setThumbnailCreator(thumbs)
    processor.setPageExtractor(new PageExtractor {
      def extractPage(p: File, o: File, n: Int): Boolean = { Files.write(o.toPath, text(n)); true }
    })
    processor.setMaxBigPdfPageSize(maxPageSize)
    processor.setTextFileCreator(texts)
    processor.setSvgImageCreator(svgs)

    processor.convertPages(pres)
    allQueued.countDown()

    def pagePdf(page: Int): File = PageArtifacts.Type.PDF.file(dir, pres.pageId(page))
    def progress: List[Int] = completion.asScala.collect { case m: PageConvertProgressMessage => m.page }.toList
    def discards: Int = completion.asScala.count(_.isInstanceOf[PresentationConversionDiscardMessage])
    def waitUntil(done: => Boolean): Unit = {
      val end = System.currentTimeMillis() + 8000
      while (!done && System.currentTimeMillis() < end) Thread.sleep(20)
      Thread.sleep(300) // let any unexpected extra message arrive
    }
  }

  it should "render every page from the uploaded PDF and report each page once" in {
    val f = new Fixture(12, Set.empty)
    f.waitUntil(f.progress.size >= 12)
    assert(f.progress.sorted == (1 to 12).toList)
    assert(f.sources.asScala.forall(_ == f.pdf))
    for (page <- 1 to 12) assert(Files.readAllBytes(f.pagePdf(page).toPath).toList == text(page).toList)
    assert(f.dir.list().toSet == Set("deck.pdf", "pages"))
    assert(f.timedOut.isEmpty && f.discards == 0)
  }

  it should "keep a big page PDF at its size, and still make the slide, when it cannot be downscaled" in {
    val f = new Fixture(3, Set.empty, maxPageSize = 0)
    f.waitUntil(f.progress.size >= 3)
    assert(f.converted.size == 3 && f.blanks.isEmpty)
    for (page <- 1 to 3) assert(Files.readAllBytes(f.pagePdf(page).toPath).toList == text(page).toList)
  }

  it should "report a timed out page once, skip queued pages and never complete" in {
    val f = new Fixture(60, Set(3, 4))
    f.waitUntil(!f.timedOut.isEmpty)
    assert(f.timedOut.size == 1)
    assert(f.discards == 1)
    assert(f.converted.size < 60 - 2)
    assert(f.progress.size < 60)
  }

  it should "report a timeout on the last page" in {
    val f = new Fixture(3, Set(3))
    f.waitUntil(!f.timedOut.isEmpty)
    assert(f.timedOut.asScala.toList == List(3))
    assert(f.discards == 1)
  }
}
