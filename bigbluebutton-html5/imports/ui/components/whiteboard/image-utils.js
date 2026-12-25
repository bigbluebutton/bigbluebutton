import {
  AssetRecordType,
  createShapeId,
} from '@bigbluebutton/tldraw';
import {
  fetchFile,
  FileUploadError,
  IMAGE_EXTENSIONS,
  isFileUploadUrl,
  signedFileUrl,
} from '/imports/ui/services/file-upload';

const MAX_IMAGE_SIDE = 512;
const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const IMAGE_ASSET_ID = /^asset:[A-Za-z0-9_-]+$/;
const TRANSPARENT_IMAGE = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>';

const isImageFile = (file) => IMAGE_MIME_TYPES.has(file?.type);

const imageAssetId = (source) => {
  if (!isFileUploadUrl(source, IMAGE_EXTENSIONS)) return null;
  const filename = source.slice(source.lastIndexOf('/') + 1);
  return AssetRecordType.createId(`upload-${filename.slice(0, filename.lastIndexOf('.'))}`);
};

const getImageDimensions = (file) => new Promise((resolve, reject) => {
  const image = new Image();
  const objectUrl = URL.createObjectURL(file);
  image.onload = () => {
    URL.revokeObjectURL(objectUrl);
    resolve({ width: image.naturalWidth, height: image.naturalHeight });
  };
  image.onerror = () => {
    URL.revokeObjectURL(objectUrl);
    reject(new Error('unsupported-type'));
  };
  image.src = objectUrl;
});

const scaledImageDimensions = ({ width, height }) => {
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(width, height));
  return { width: width * scale, height: height * scale };
};

const isValidImageShape = (shape) => {
  if (shape?.type !== 'image' || shape?.typeName !== 'shape') return false;
  if (!isFileUploadUrl(shape?.meta?.bbbImageSrc, IMAGE_EXTENSIONS)) return false;
  if (!IMAGE_ASSET_ID.test(shape?.props?.assetId || '')) return false;
  if (shape.props.assetId !== imageAssetId(shape.meta.bbbImageSrc)) return false;
  if (shape?.props?.url) return false;
  if (shape?.props?.crop) return false;
  return [shape?.props?.w, shape?.props?.h]
    .every((dimension) => Number.isFinite(dimension) && dimension > 0 && dimension <= 100000);
};

const getShapesAndDescendants = (editor, shapes = []) => {
  if (!editor) return [];
  return [...editor.getShapeAndDescendantIds(shapes.map(({ id }) => id))]
    .map((id) => editor.getShape(id))
    .filter(Boolean);
};

const hasValidImageShape = (editor, shapes) => (
  getShapesAndDescendants(editor, shapes).some(isValidImageShape)
);

const ensureImageAsset = async (editor, shape) => {
  if (!isValidImageShape(shape)) return;
  const existing = editor.store.get(shape.props.assetId);
  if (
    existing?.meta?.bbbImageSrc === shape.meta.bbbImageSrc
    && existing.props?.src
    && !existing.props.src.startsWith('data:')
  ) return;
  const src = await signedFileUrl(shape.meta.bbbImageSrc, IMAGE_EXTENSIONS);
  if (!src) return;
  const asset = AssetRecordType.create({
    id: shape.props.assetId,
    type: 'image',
    typeName: 'asset',
    meta: { bbbImageSrc: shape.meta.bbbImageSrc },
    props: {
      w: shape.props.w,
      h: shape.props.h,
      src,
      name: '',
      isAnimated: false,
      mimeType: null,
    },
  });
  editor.store.mergeRemoteChanges(() => editor.store.put([asset]));
};

const ensureImageAssets = async (editor, shapes) => {
  await Promise.all(
    shapes.filter(isValidImageShape).map((shape) => ensureImageAsset(editor, shape)),
  );
};

const createImageShape = async (editor, file, upload, point, onCreate) => {
  if (file.size > window.meetingClientSettings.public.fileUpload.maxFileSizeKb * 1024) {
    throw new FileUploadError('too-large');
  }
  const naturalDimensions = await getImageDimensions(file);
  const uploaded = await upload(file);
  const { width, height } = scaledImageDimensions(naturalDimensions);
  const assetId = imageAssetId(uploaded.url);
  if (!assetId) throw new Error('upload-failed');
  const shapeId = createShapeId();
  const center = point ?? editor.getViewportPageCenter();
  const shape = {
    id: shapeId,
    type: 'image',
    x: center.x - width / 2,
    y: center.y - height / 2,
    meta: { bbbImageSrc: uploaded.url },
    props: {
      assetId,
      w: width,
      h: height,
      url: '',
      crop: null,
    },
  };
  await ensureImageAsset(editor, { ...shape, typeName: 'shape' });
  editor.mark('paste');
  onCreate(shapeId);
  editor.createShapes([shape]).select(shapeId);
  return shapeId;
};

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = reject;
  reader.readAsDataURL(blob);
});

const withEmbeddedImageAssets = async (editor, shapes, render) => {
  const imageShapes = getShapesAndDescendants(editor, shapes).filter(isValidImageShape);
  if (imageShapes.length === 0) return render();

  const embeddedAssets = await Promise.all(imageShapes.map(async (shape) => {
    try {
      const response = await fetchFile(shape.meta.bbbImageSrc, IMAGE_EXTENSIONS);
      return {
        id: shape.props.assetId,
        src: await blobToDataUrl(await response.blob()),
        shape,
      };
    } catch {
      return { id: shape.props.assetId, src: TRANSPARENT_IMAGE, shape };
    }
  }));

  editor.store.mergeRemoteChanges(() => {
    embeddedAssets.forEach(({ id, src }) => {
      const asset = editor.store.get(id);
      if (asset) editor.store.put([{ ...asset, props: { ...asset.props, src } }]);
    });
  });

  try {
    return await render();
  } finally {
    await ensureImageAssets(editor, imageShapes);
  }
};

export {
  createImageShape,
  ensureImageAsset,
  ensureImageAssets,
  IMAGE_MIME_TYPES,
  hasValidImageShape,
  isImageFile,
  isValidImageShape,
  withEmbeddedImageAssets,
};
