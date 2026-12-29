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

package org.bigbluebutton.presentation;

import java.util.HashMap;
import java.util.Map;

import org.bigbluebutton.api2.IBbbWebApiGWApp;
import org.bigbluebutton.presentation.messages.DocConversionProgress;
import org.bigbluebutton.presentation.messages.OfficeToPdfConversionFailed;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class OfficeToPdfConversionSuccessFilter {
  private static Logger log = LoggerFactory.getLogger(OfficeToPdfConversionSuccessFilter.class);

  private final IBbbWebApiGWApp gw;

  private static Map<String, String> conversionMessagesMap = new HashMap<String, String>();

  public OfficeToPdfConversionSuccessFilter(IBbbWebApiGWApp m) {
    gw = m;
    conversionMessagesMap.put(
        ConversionMessageConstants.OFFICE_DOC_CONVERSION_SUCCESS_KEY,
        "Office document successfully converted.");
    conversionMessagesMap.put(
        ConversionMessageConstants.OFFICE_DOC_CONVERSION_FAILED_KEY,
        "Failed to convert Office document.");
    conversionMessagesMap.put(
        ConversionMessageConstants.OFFICE_DOC_CONVERSION_INVALID_KEY,
        "Invalid Office document detected, it will not be converted.");
  }

  public boolean didConversionSucceed(UploadedPresentation pres) {
    return ConversionMessageConstants.OFFICE_DOC_CONVERSION_SUCCESS_KEY.equals(pres.getConversionStatus());
  }

  public void sendOfficeToPdfConversionFailed(UploadedPresentation pres) {
    // Preserve specific rejections from the Office pre-check and the PPTX expander.
    String status = pres.getConversionStatus();
    String messageKey = ConversionMessageConstants.OFFICE_DOC_CONVERSION_INVALID_KEY.equals(status)
            || ConversionMessageConstants.PPTX_RESOURCE_LIMIT_EXCEEDED_KEY.equals(status)
            ? status : ConversionMessageConstants.OFFICE_DOC_CONVERSION_FAILED_KEY;
    OfficeToPdfConversionFailed error = new OfficeToPdfConversionFailed(pres.getPodId(),
            pres.getMeetingId(),
            pres.getName(),
            messageKey,
            pres.getTemporaryPresentationId(),
            pres.getId(),
            3);
    gw.sendDocConversionMsg(error);
  }

  public void sendProgress(UploadedPresentation pres) {
    DocConversionProgress progress = new DocConversionProgress(pres.getPodId(),
      pres.getMeetingId(),
      pres.getId(),
      pres.getId(),
      pres.getName(),
      "notUsedYet",
      "notUsedYet",
      pres.isDownloadable(),
      pres.isRemovable(),
      pres.getConversionStatus(),
      pres.getTemporaryPresentationId());
    gw.sendDocConversionMsg(progress);
  }

}
