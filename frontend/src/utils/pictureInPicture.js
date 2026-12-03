export function isPictureInPictureSupported() {
  return Boolean(
    typeof document !== 'undefined'
    && document.pictureInPictureEnabled
    && typeof HTMLVideoElement !== 'undefined'
    && typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function',
  );
}
