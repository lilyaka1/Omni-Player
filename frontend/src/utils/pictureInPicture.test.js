import assert from 'node:assert/strict';
import test from 'node:test';
import { isPictureInPictureSupported } from './pictureInPicture.js';

function setGlobal(name, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value,
  });
  return () => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  };
}

test('PiP detection is false when browser APIs are missing', () => {
  assert.equal(isPictureInPictureSupported(), false);
});

test('PiP detection requires both browser enablement and the video request API', () => {
  const restoreDocument = setGlobal('document', { pictureInPictureEnabled: true });
  class VideoElement {}
  VideoElement.prototype.requestPictureInPicture = function requestPictureInPicture() {};
  const restoreVideoElement = setGlobal('HTMLVideoElement', VideoElement);

  try {
    assert.equal(isPictureInPictureSupported(), true);
    VideoElement.prototype.requestPictureInPicture = undefined;
    assert.equal(isPictureInPictureSupported(), false);
  } finally {
    restoreVideoElement();
    restoreDocument();
  }
});
