const extensionOf = (filename) => (filename ? filename.split('.').slice(-1)[0] : '');

// The converted file is offered as its own download only when it is a different
// file from the original; extensions compare case-insensitively, as on the server.
const hasSeparateConvertedFile = (name, filenameConverted) => !!filenameConverted
  && extensionOf(filenameConverted).toLowerCase() !== extensionOf(name).toLowerCase();

export default {
  hasSeparateConvertedFile,
};
