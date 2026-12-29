/**
 * BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
 *
 * Copyright (c) 2015 BigBlueButton Inc. and by respective authors (see below).
 *
 * This program is free software; you can redistribute it and/or modify it under the
 * terms of the GNU Lesser General Public License as published by the Free Software
 * Foundation; either version 3.0 of the License, or (at your option) any later
 * version.
 *
 * BigBlueButton is distributed in the hope that it will be useful, but WITHOUT ANY
 * WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
 * PARTICULAR PURPOSE. See the GNU Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License along
 * with BigBlueButton; if not, see <http://www.gnu.org/licenses/>.
 *
 */

package org.bigbluebutton.presentation.imp;


import java.util.ArrayList;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

import org.bigbluebutton.presentation.RejectedPresentationRegistry;
import org.bigbluebutton.presentation.messages.PageConvertProgressMessage;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class PdfSlidesGenerationService {
  private static Logger log = LoggerFactory.getLogger(PdfSlidesGenerationService.class);

  private ExecutorService executor;

  private BlockingQueue<PageToConvert> messages = new LinkedBlockingQueue<PageToConvert>();

  private PresentationConversionCompletionService presentationConversionCompletionService;

  private RejectedPresentationRegistry rejectedPresentations;

  public PdfSlidesGenerationService(int numConversionThreads) {
    executor = Executors.newFixedThreadPool(numConversionThreads);
  }

  public Future<?> process(PageToConvert pageToConvert) {
    return executor.submit(() -> {
      try {
        // bbb-apps-akka refused this presentation while the page was queued; do not convert it.
        if (rejectedPresentations != null
                && rejectedPresentations.isRejected(pageToConvert.getMeetingId(), pageToConvert.getPresId())) {
          log.info("Skipping page {} of rejected presentation [{}] in meeting [{}]",
                  pageToConvert.getPageNumber(), pageToConvert.getPresId(), pageToConvert.getMeetingId());
          return;
        }

        if (pageToConvert.isConversionStopped()) {
          log.info("Skipping page {} of presentation [{}] in meeting [{}]: another page timed out",
                  pageToConvert.getPageNumber(), pageToConvert.getPresId(), pageToConvert.getMeetingId());
          return;
        }

        log.info("Starting conversion for page {}", pageToConvert.getPageNumber());
        boolean success = pageToConvert.convert();

        if (!success) {
          log.warn("Conversion cancelled for page {}", pageToConvert.getPageNumber());
          return;
        }

        log.info("Conversion finished for page {}, sending progress message", pageToConvert.getPageNumber());

//        PageConvertProgressMessage msg = new PageConvertProgressMessage(
//                pageToConvert.getPageNumber(),
//                pageToConvert.getPresId(),
//                pageToConvert.getMeetingId(),
//                new ArrayList<>());
//
//        presentationConversionCompletionService.handle(msg);
        log.info("Progress message handled for page {} of presentation [{}] in meeting [{}]", pageToConvert.getPageNumber(), pageToConvert.getPresId(), pageToConvert.getMeetingId());
      } catch (Throwable t) {
        log.error("Conversion task failed for page {} of presentation [{}] in meeting [{}]", pageToConvert.getPageNumber(), pageToConvert.getPresId(), pageToConvert.getMeetingId(), t);
      }
    });
  }

  public void setPresentationConversionCompletionService(PresentationConversionCompletionService s) {
    this.presentationConversionCompletionService = s;
  }

  public void setRejectedPresentationRegistry(RejectedPresentationRegistry rejectedPresentations) {
    this.rejectedPresentations = rejectedPresentations;
  }

  public void stop() {
    executor.shutdownNow();
  }

  public void sendMessage(PageConvertProgressMessage msg) {
    presentationConversionCompletionService.handle(msg);
  }
}
