import { useEffect, useState } from 'react';
import type { IntlShape } from 'react-intl';
import { v4 as uuid } from 'uuid';
import Auth from '/imports/ui/services/auth';
import apolloContextHolder from '/imports/ui/core/graphql/apolloContextHolder/apolloContextHolder';
import { signBbbWebPath } from '/imports/ui/services/signed-url';
import { fileUploadRequestTokenMutation } from './mutation';
import { getFileUploadToken } from './queries';

type FileGroup = 'image' | 'file';
type FileType = {
  mime: string;
  extensions: string[];
  group: FileGroup;
  label?: string;
  labelFromName?: boolean;
};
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

const extensionOf = (name: string) => name.toLowerCase().match(/\.([a-z0-9]+(?:\.[a-z0-9]+)*)$/)?.[1] || '';

export const fileTypeLabel = (name: string, mime: string): string => {
  const extension = extensionOf(name);
  const type = FILE_TYPES.find(({ mime: candidate, extensions }) => (
    candidate === mime && extensions.includes(extension)
  ));
  if (!type) return '';
  return type.labelFromName ? extension.toUpperCase() : type.label || '';
};

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const isFileUploadUrl = (url: string, extensions: Set<string>): boolean => {
  const extensionPattern = Array.from(extensions, escapeRegex).join('|');
  if (!extensionPattern) return false;
  const pattern = new RegExp(`^/bigbluebutton/fileUpload/${escapeRegex(String(Auth.meetingID || ''))}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.(${extensionPattern})$`);
  return pattern.test(url);
};

const signedUrlCache = new Map<string, Promise<string>>();

export const signedFileUrl = (url: string, extensions: Set<string>): Promise<string> => {
  if (!isFileUploadUrl(url, extensions)) return Promise.resolve('');
  const existing = signedUrlCache.get(url);
  if (existing) return existing;
  const finalPath = `${window.meetingClientSettings.public.app.bbbWebBase}${url.slice('/bigbluebutton'.length)}`;
  const signed = signBbbWebPath(finalPath).then((query) => `${finalPath}?${query}`);
  signedUrlCache.set(url, signed);
  return signed;
};

export const useSignedFileUrl = (url: string, extensions: Set<string>): string => {
  const [signedUrl, setSignedUrl] = useState('');
  useEffect(() => {
    let current = true;
    setSignedUrl('');
    signedFileUrl(url, extensions).then((value) => current && setSignedUrl(value));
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
  if (activeUploads >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
  activeUploads += 1;
  try { return await operation(); } finally {
    activeUploads -= 1;
    waiting.shift()?.();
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
  const extension = extensionOf(file.name);
  const allowed = FILE_TYPES.filter(({ group }) => options.groups.includes(group));
  const type = allowed.find(({ extensions }) => extensions.includes(extension));
  if (!type || (type.group === 'image' && file.type && file.type !== type.mime)) {
    throw new FileUploadError('unsupported-type');
  }
  if (file.size > window.meetingClientSettings.public.fileUpload.maxFileSizeKb * 1024) {
    throw new FileUploadError('too-large');
  }
  return schedule(async () => {
    const uploadToken = await requestToken(options);
    const path = `${window.meetingClientSettings.public.app.bbbWebBase}/fileUpload/upload`;
    const signature = await signBbbWebPath(path, uploadToken);
    const form = new FormData();
    form.append('file', file, file.name);
    const response = await fetch(`${path}?${signature}&uploadToken=${encodeURIComponent(uploadToken)}`, {
      method: 'POST', credentials: 'include', body: form,
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reasons: Record<string, FileUploadReason> = {
        unsupported_file_type: 'unsupported-type',
        file_too_large: 'too-large',
        image_dimensions_exceed_maximum: 'image-too-large',
        meeting_file_limit_exceeded: 'quota-exceeded',
        meeting_quota_exceeded: 'quota-exceeded',
        user_quota_exceeded: 'user-quota-exceeded',
        unauthorized: 'unauthorized',
      };
      throw new FileUploadError(reasons[body.code] || 'upload-failed', {
        dimensions: body.maxWidth && body.maxHeight
          ? { maxWidth: body.maxWidth, maxHeight: body.maxHeight }
          : undefined,
      });
    }
    if (!body.url) throw new FileUploadError('upload-failed');
    return {
      url: body.url, name: body.name, size: body.size, mime: body.mime,
    };
  });
};

export const uploadImage = (file: File, surface: string): Promise<UploadedFile> => uploadFile(file, { surface, groups: ['image'] });

export const uploadErrorMessage = (intl: IntlShape, error: FileUploadError, name: string): string => {
  const maxSize = window.meetingClientSettings.public.fileUpload.maxFileSizeKb / 1024;
  const max = Number.isInteger(maxSize) ? `${maxSize}` : maxSize.toFixed(1).replace(/\.0$/, '');
  return intl.formatMessage(
    { id: `app.fileUpload.error.${error.reason}` },
    {
      name, max: error.reason === 'too-many-files' ? error.max : max, maxWidth: error.dimensions?.maxWidth, maxHeight: error.dimensions?.maxHeight,
    },
  );
};
