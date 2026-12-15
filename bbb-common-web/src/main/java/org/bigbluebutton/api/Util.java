package org.bigbluebutton.api;

import java.io.File;
import java.io.IOException;
import java.net.MalformedURLException;
import java.net.URL;
import java.security.SecureRandom;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.apache.commons.codec.digest.DigestUtils;
import org.apache.commons.io.FilenameUtils;
import org.apache.commons.lang3.StringUtils;

public final class Util {

	private static final Pattern MEETING_ID_PATTERN = Pattern.compile("^[a-z0-9-]+$");
	private static final Pattern PRES_ID_PATTERN = Pattern.compile("^[a-z0-9-]+$");
	// see https://www.baeldung.com/java-regexp-escape-char#1-escaping-using-backslash
	private static final Pattern PRES_FILE_ID_PATTERN = Pattern.compile("^[a-z0-9-]+\\.[a-zA-Z]{3,4}$");

	private static final SecureRandom RANDOM = new SecureRandom();
	private static final String CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
	private static final String DIGITS = "0123456789";

	private Util() {
		throw new IllegalStateException("Utility class");
	}

	public static String extractFilenameFromUrl(String preUploadedPresentation) throws MalformedURLException {
		URL url = new URL(preUploadedPresentation);
		String filename = FilenameUtils.getName(url.getPath());
		String extension = FilenameUtils.getExtension(url.getPath());
		if (extension == null || extension.isEmpty()) return null;
		return filename;
	}

	public static boolean isMeetingIdValidFormat(String id) {
		Matcher matcher = MEETING_ID_PATTERN.matcher(id);
		if (matcher.matches()) {
			return true;
		}
		return false;
	}

	public static boolean isPresIdValidFormat(String id) {
		Matcher matcher = PRES_ID_PATTERN.matcher(id);
		if (matcher.matches()) {
			return true;
		}
		return false;
	}

	public static boolean isPresFileIdValidFormat(String id) {
		Matcher matcher = PRES_FILE_ID_PATTERN.matcher(id);
		if (matcher.matches()) {
			return true;
		}
		return false;
	}

	public static String generatePresentationId(String presFilename) {
		long timestamp = System.currentTimeMillis();
		String uuid = UUID.randomUUID().toString();
		return DigestUtils.sha1Hex(presFilename + uuid) + "-" + timestamp;
	}

	public static String createNewFilename(String presId, String fileExt) {
		if (fileExt != null && !fileExt.isEmpty()) {
			return presId + "." + fileExt;
		} else {
			return presId;
		}
	}
	
	public static File createPresentationDir(String meetingId, String presentationDir, String presentationId) {
		if (Util.isMeetingIdValidFormat(meetingId) && Util.isPresIdValidFormat(presentationId)) {
			String meetingPath = presentationDir + File.separatorChar + meetingId + File.separatorChar + meetingId;
			String presPath = meetingPath + File.separatorChar + presentationId;
			File dir = new File(presPath);
			if (dir.mkdirs()) {
				return dir;
			}
		}

		return null;
	}

	public static File getMeetingDirPath(String presentationBaseDir, String meetingId) {
		if (Util.isMeetingIdValidFormat(meetingId)) {
			String meetingPath = presentationBaseDir + File.separatorChar + meetingId + File.separatorChar + meetingId;
			File dir = new File(meetingPath);
			if (dir.isDirectory() && dir.exists()) {
				return dir;
			}
		}

		return null;
	}

	public static File getPresentationDir(String presentationBaseDir, String meetingId, String presentationId) {
		if (Util.isMeetingIdValidFormat(meetingId) && Util.isPresIdValidFormat(presentationId)) {
			String meetingPath = presentationBaseDir + File.separatorChar + meetingId + File.separatorChar + meetingId;
			String presPath = meetingPath + File.separatorChar + presentationId;
			File dir = new File(presPath);
			if (dir.isDirectory() && dir.exists()) {
				return dir;
			}
		}

		return null;
	}

	public String stripPresBaseDirFromPath(String presentationBaseDir, String path) {
		if (path.startsWith(presentationBaseDir)) {
			String presBaseDir = presentationBaseDir;
			if (! presBaseDir.endsWith("/")) {
				presBaseDir = presBaseDir.concat("/");
				return StringUtils.removeStart(path, presBaseDir);
			} else {
				return StringUtils.removeStart(path, presBaseDir);
			}
		}
		return path;
	}

	public static File getPresFileDownloadMarker(File presBaseDir, String presId, String downloadableExtension) {
		if (presBaseDir != null) {
			String downloadMarker = presId.concat(".").concat(downloadableExtension).concat(".downloadable");
			return new File(presBaseDir.getAbsolutePath() + File.separatorChar + downloadMarker);
		}
		return null;
	}

	public static void deleteAllDownloadableMarksInPresentations(File presFileDir) {
		// Delete files with .downloadable at the end of its filename
		File[] presFiles = presFileDir == null ? null : presFileDir.listFiles();
		if (presFiles == null) return;
		for (File presFile : presFiles) {
			if (presFile.isFile() && presFile.getName().endsWith(".downloadable")) {
				presFile.delete();
			}
		}
	}

	public static void makePresentationDownloadable(
		File presFileDir,
		String presId,
		boolean downloadable,
		String downloadableExtension
	) throws IOException {
		File downloadMarker = Util.getPresFileDownloadMarker(presFileDir, presId, downloadableExtension);
		if (downloadable && downloadMarker != null && ! downloadMarker.exists()) {
			Util.deleteAllDownloadableMarksInPresentations(presFileDir);
			downloadMarker.createNewFile();
		} else if (!downloadable) {
			// A presentation has at most one downloadable file; disabling clears whichever one it is.
			Util.deleteAllDownloadableMarksInPresentations(presFileDir);
		}
	}

	public static String randomAlphanumeric(int count) {
		return randomString(CHARS, count);
	}

	public static String randomNumeric(int count) {
		return randomString(DIGITS, count);
	}

	private static String randomString(String alphabet, int count) {
		StringBuilder sb = new StringBuilder();
		for (int i = 0; i < count; i++) {
			sb.append(alphabet.charAt(RANDOM.nextInt(alphabet.length())));
		}
		return sb.toString();
	}
}
