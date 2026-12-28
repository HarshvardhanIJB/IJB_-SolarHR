/*
 * The walker lives in core, where the bill photos use it too: a check-in photo and a bill photo are
 * stripped of their metadata by the same code.
 */
export { stripJpegMetadata } from '@solarhr/core';
