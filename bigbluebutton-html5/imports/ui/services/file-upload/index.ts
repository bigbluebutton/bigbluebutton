import { useEffect, useState } from 'react';
import type { IntlShape } from 'react-intl';
import { v4 as uuid } from 'uuid';
import Auth from '/imports/ui/services/auth';
import meetingClientSettingsInitialValues from '/imports/ui/core/initial-values/meetingClientSettings';
import apolloContextHolder from '/imports/ui/core/graphql/apolloContextHolder/apolloContextHolder';
import { signBbbWebPath } from '/imports/ui/services/signed-url';
import { fileUploadRequestTokenMutation } from './mutation';
import { getFileUploadToken } from './queries';
import {
  isDeclaredImageTypeAllowed, lastExtension, matchingExtension, pathnameOf, truncateToOneDecimal,
  uploadFailureReason, type UploadFileType,
} from './logic';

export { lastExtension } from './logic';

type FileGroup = 'image' | 'file';
type FileType = UploadFileType;
export type FileUploadReason = 'unsupported-type' | 'too-large' | 'image-too-large'
  | 'quota-exceeded' | 'user-quota-exceeded' | 'unauthorized' | 'disabled'
  | 'too-many-files' | 'upload-failed';

export const FILE_TYPES: FileType[] = [
  {
    mime: 'image/png', extensions: ['png'], group: 'image', label: 'PNG',
  },
  {
    mime: 'image/jpeg', extensions: ['jpg', 'jpeg'], group: 'image', label: 'JPEG',
  },
  {
    mime: 'image/gif', extensions: ['gif'], group: 'image', label: 'GIF',
  },
  {
    mime: 'image/webp', extensions: ['webp'], group: 'image', label: 'WEBP',
  },
  {
    mime: 'application/pdf', extensions: ['pdf'], group: 'file', label: 'PDF', labelFromName: true,
  },
  {
    mime: 'video/mp4', extensions: ['mp4'], group: 'file', label: 'MP4', labelFromName: true,
  },
  {
    mime: 'audio/mpeg', extensions: ['mp3'], group: 'file', label: 'MP3', labelFromName: true,
  },
  {
    mime: 'application/x-7z-compressed', extensions: ['7z'], group: 'file', label: '7Z', labelFromName: true,
  },
  {
    mime: 'application/vnd.rar', extensions: ['rar'], group: 'file', label: 'RAR', labelFromName: true,
  },
  {
    mime: 'application/x-tar', extensions: ['tar'], group: 'file', label: 'TAR', labelFromName: true,
  },
  {
    mime: 'application/gzip', extensions: ['tar.gz', 'tgz', 'gz'], group: 'file', label: 'GZ', labelFromName: true,
  },
  {
    mime: 'application/x-bzip2', extensions: ['tar.bz2', 'tbz2', 'bz2'], group: 'file', label: 'BZ2', labelFromName: true,
  },
  {
    mime: 'application/x-xz', extensions: ['tar.xz', 'txz', 'xz'], group: 'file', label: 'XZ', labelFromName: true,
  },
  {
    mime: 'application/zstd', extensions: ['tar.zst', 'tzst', 'zst'], group: 'file', label: 'ZST', labelFromName: true,
  },
  {
    mime: 'application/zip', extensions: ['zip'], group: 'file', label: 'ZIP', labelFromName: true,
  },
  {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extensions: ['docx'], group: 'file', label: 'DOCX', labelFromName: true,
  },
  {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', extensions: ['xlsx'], group: 'file', label: 'XLSX', labelFromName: true,
  },
  {
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', extensions: ['pptx'], group: 'file', label: 'PPTX', labelFromName: true,
  },
  {
    mime: 'application/vnd.oasis.opendocument.text', extensions: ['odt'], group: 'file', label: 'ODT', labelFromName: true,
  },
  {
    mime: 'application/vnd.oasis.opendocument.spreadsheet', extensions: ['ods'], group: 'file', label: 'ODS', labelFromName: true,
  },
  {
    mime: 'application/vnd.oasis.opendocument.presentation', extensions: ['odp'], group: 'file', label: 'ODP', labelFromName: true,
  },
  {
    mime: 'text/plain; charset=utf-8',
    extensions: ['txt', 'md', 'csv', 'tsv', 'json', 'xml', 'yml', 'yaml', 'ini', 'conf', 'cfg', 'toml', 'log'],
    group: 'file',
    label: 'TXT',
    labelFromName: true,
  },
];
export const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
export const FILE_EXTENSIONS = new Set(FILE_TYPES.flatMap(({ extensions }) => extensions));

export class FileUploadError extends Error {
  reason: FileUploadReason;

  dimensions?: { maxWidth: number; maxHeight: number };

  max?: number;

  constructor(
    reason: FileUploadReason,
    options: { dimensions?: { maxWidth: number; maxHeight: number }; max?: number } = {},
  ) {
    super(reason);
    this.name = 'FileUploadError';
    this.reason = reason;
    this.dimensions = options.dimensions;
    this.max = options.max;
  }
}

export const fileTypeLabel = (name: string, mime: string): string => {
  const type = FILE_TYPES.find((candidate) => candidate.mime === mime && matchingExtension(name, candidate));
  if (!type) return '';
  const extension = matchingExtension(name, type);
  return type.labelFromName ? extension.toUpperCase() : type.label || '';
};

export const fileTypeLabelFromName = (name: string): string => {
  const type = FILE_TYPES.find((candidate) => matchingExtension(name, candidate));
  if (!type) return '';
  const extension = matchingExtension(name, type);
  return type.labelFromName ? extension.toUpperCase() : type.label || '';
};

// eslint-disable-next-line max-len
const FILE_UPLOAD_URL_PATTERN = /^\/bigbluebutton\/fileUpload\/([A-Za-z0-9-]+)\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.([a-z0-9]{2,5})$/;

export const isFileUploadUrl = (url: string, extensions: Set<string>): boolean => {
  const match = FILE_UPLOAD_URL_PATTERN.exec(url);
  return Boolean(match && match[1] === Auth.meetingID && extensions.has(match[2]));
};

const signedUrlCache = new Map<string, Promise<string>>();

export const signedFileUrl = (url: string, extensions: Set<string>): Promise<string> => {
  if (!isFileUploadUrl(url, extensions)) return Promise.resolve('');
  const existing = signedUrlCache.get(url);
  if (existing) return existing;
  const finalPath = `${window.meetingClientSettings.public.app.bbbWebBase}${url.slice('/bigbluebutton'.length)}`;
  const signed = signBbbWebPath(pathnameOf(finalPath, window.location.origin)).then((query) => `${finalPath}?${query}`);
  signedUrlCache.set(url, signed);
  signed.catch(() => {
    if (signedUrlCache.get(url) === signed) signedUrlCache.delete(url);
  });
  return signed;
};

export const useSignedFileUrl = (url: string, extensions: Set<string>): string => {
  const [signedUrl, setSignedUrl] = useState('');
  useEffect(() => {
    let current = true;
    setSignedUrl('');
    signedFileUrl(url, extensions)
      .then((value) => current && setSignedUrl(value))
      .catch(() => current && setSignedUrl(''));
    return () => { current = false; };
  }, [url, extensions]);
  return signedUrl;
};

export const fetchFile = async (url: string, extensions: Set<string>): Promise<Response> => {
  const signedUrl = await signedFileUrl(url, extensions);
  if (!signedUrl) throw new FileUploadError('unsupported-type');
  const response = await fetch(signedUrl, { credentials: 'include' });
  if (!response.ok) throw new FileUploadError('upload-failed');
  return response;
};

type UploadOptions = { surface: string; chatId?: string; groups: FileGroup[] };
export type UploadedFile = { url: string; name: string; size: number; mime: string };
let activeUploads = 0;
const waiting: Array<() => void> = [];

const schedule = async <T>(operation: () => Promise<T>): Promise<T> => {
  const limit = window.meetingClientSettings.public.fileUpload.maxConcurrentUploads;
  if (activeUploads >= limit) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    activeUploads += 1;
  }
  try { return await operation(); } finally {
    const next = waiting.shift();
    if (next) next();
    else activeUploads -= 1;
  }
};

const requestToken = async (options: UploadOptions): Promise<string> => {
  const client = apolloContextHolder.getClient();
  const requestId = uuid();
  await client.mutate({
    mutation: fileUploadRequestTokenMutation,
    variables: { surface: options.surface, requestId, chatId: options.chatId },
  });
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    // Polling is deliberately sequential so at most one token query is in flight.
    // eslint-disable-next-line no-await-in-loop
    const result = await client.query({
      query: getFileUploadToken,
      variables: { requestId },
      fetchPolicy: 'network-only',
    });
    const row = result.data.user_fileUploadToken[0];
    if (row) {
      if (row.token) return row.token;
      if (row.errorCode === 'surface_disabled') throw new FileUploadError('disabled');
      if (row.errorCode === 'not_allowed') throw new FileUploadError('unauthorized');
      throw new FileUploadError('upload-failed');
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
  throw new FileUploadError('upload-failed');
};

export const uploadFile = async (file: File, options: UploadOptions): Promise<UploadedFile> => {
  const extension = lastExtension(file.name);
  const allowed = FILE_TYPES.filter(({ group }) => options.groups.includes(group));
  const type = allowed.find(({ extensions }) => extensions.includes(extension));
  if (!type || (type.group === 'image' && !isDeclaredImageTypeAllowed(file.type, allowed))) {
    throw new FileUploadError('unsupported-type');
  }
  if (file.size > window.meetingClientSettings.public.fileUpload.maxFileSizeKb * 1024) {
    throw new FileUploadError('too-large');
  }
  return schedule(async () => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const uploadToken = await requestToken(options);
      const path = `${window.meetingClientSettings.public.app.bbbWebBase}/fileUpload/upload`;
      const signature = await signBbbWebPath(pathnameOf(path, window.location.origin), uploadToken);
      const form = new FormData();
      form.append('file', file, file.name);
      const { uploadTimeoutMs } = window.meetingClientSettings.public.fileUpload;
      // Browser timers cannot represent delays above the signed 32-bit limit.
      const timeoutMs = Number.isInteger(uploadTimeoutMs) && uploadTimeoutMs > 0 && uploadTimeoutMs <= 2147483647
        ? uploadTimeoutMs
        : meetingClientSettingsInitialValues.public.fileUpload.uploadTimeoutMs;
      const controller = new AbortController();
      timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      const response = await fetch(`${path}?${signature}&uploadToken=${encodeURIComponent(uploadToken)}`, {
        method: 'POST', credentials: 'include', body: form, signal: controller.signal,
      });
      const body = await response.json().catch(() => ({}));
      if (controller.signal.aborted) throw new FileUploadError('upload-failed');
      if (!response.ok) {
        throw new FileUploadError(uploadFailureReason(response.status, body.code) as FileUploadReason, {
          dimensions: body.maxWidth && body.maxHeight
            ? { maxWidth: body.maxWidth, maxHeight: body.maxHeight }
            : undefined,
        });
      }
      if (!body.url) throw new FileUploadError('upload-failed');
      return {
        url: body.url, name: body.name, size: body.size, mime: body.mime,
      };
    } catch (error) {
      if (error instanceof FileUploadError) throw error;
      throw new FileUploadError('upload-failed');
    } finally {
      clearTimeout(timeoutId);
    }
  });
};

export const uploadImage = (file: File, surface: string): Promise<UploadedFile> => uploadFile(file, { surface, groups: ['image'] });

export const uploadErrorMessage = (intl: IntlShape, error: FileUploadError, name: string): string => {
  const maxSize = window.meetingClientSettings.public.fileUpload.maxFileSizeKb / 1024;
  const max = truncateToOneDecimal(maxSize);
  return intl.formatMessage(
    { id: `app.fileUpload.error.${error.reason}` },
    {
      name, max: error.reason === 'too-many-files' ? error.max : max, maxWidth: error.dimensions?.maxWidth, maxHeight: error.dimensions?.maxHeight,
    },
  );
};
