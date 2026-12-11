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

package org.bigbluebutton.api;

import java.util.ArrayList;

public class ApiErrors {
	private ArrayList<String[]> errors = new ArrayList<String[]>();

	public void nonUniqueVoiceBridgeError() {
		errors.add(new String[] {"nonUniqueVoiceBridge", "The selected voice bridge is already in use."});
	}

	public void clientSettingsOverrideError(String detail) {
		errors.add(new String[] {"clientSettingsOverrideValidationError", "The client settings override has the following issue(s): " + detail});
	}

	public ArrayList<String[]> getErrors() {
		return errors;
	}
}
