/**
 * BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
 * 
 * Copyright (c) 2012 BigBlueButton Inc. and by respective authors (see below).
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

import java.io.File;
import java.time.Duration;
import java.util.List;

import org.bigbluebutton.presentation.PageExtractor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class PageExtractorImp implements PageExtractor {
  private static Logger log = LoggerFactory.getLogger(PageExtractorImp.class);

  private String qpdf = "/usr/bin/qpdf";
  private String pdfseparate = "/usr/bin/pdfseparate";

  private long extractTimeoutInMs = 10000; // 10sec

  public boolean extractPage(File presentationFile, File output, int page) {
    // pdfseparate copies everything that the resources of a page list, even if the page does not use it.
    // In many documents all pages share one list, so each page took seconds and got the images of all.
    // qpdf copies only what the page uses, but keeps the outline of the whole document; pdfseparate
    // then removes that from the small file, so the output has no more than it always had.
    if (new File(qpdf).canExecute()) {
      File singlePage = new File(output.getAbsolutePath() + ".qpdf");
      try {
        // Many PDFs that poppler renders make qpdf warn; without the option that counts as a failure
        boolean extracted = exec(List.of(qpdf, "--warning-exit-0", presentationFile.getAbsolutePath(),
            "--pages", ".", String.valueOf(page), "--", singlePage.getAbsolutePath()));
        if (extracted && separate(singlePage, output, 1)) return true;
      } finally {
        singlePage.delete();
      }
      log.warn("qpdf failed to extract page {} of {}, using only pdfseparate", page, presentationFile);
    }
    return separate(presentationFile, output, page);
  }

  private boolean separate(File source, File output, int page) {
    return exec(List.of(pdfseparate, "-f", String.valueOf(page), "-l", String.valueOf(page),
        source.getAbsolutePath(), output.getAbsolutePath()));
  }

  private boolean exec(List<String> command) {
    return new ExternalProcessExecutor().exec(command, Duration.ofMillis(extractTimeoutInMs));
  }

  void setCommands(String qpdf, String pdfseparate) {
    this.qpdf = qpdf;
    this.pdfseparate = pdfseparate;
  }

  public void setExtractTimeoutInMs(long extractTimeoutInMs) {
    this.extractTimeoutInMs = extractTimeoutInMs;
  }
}
