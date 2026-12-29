/**
 * Analyze-route image pipeline (extracted from src/app/api/analyze/route.ts,
 * wave 74): adaptive processing of the main plant photo, server-side pairing
 * of the under-canopy second view, and processing of that second view.
 * One-directional dependency: the analyze route imports these helpers;
 * this module imports only the base64 helper and the Logger type.
 * Processing failures throw — the route owns the fail-closed responses.
 */
import { base64ToBuffer } from '@/lib/base64';
import type { Logger } from '@/lib/logger';

export interface ProcessedAnalyzeImage {
  info: any;
  base64: string;
}

export async function processAnalyzeMainImage(plantImage: string, log: Logger): Promise<ProcessedAnalyzeImage> {
  let processedImageInfo = null;
  let imageBase64ForAI = null;
const { buffer } = base64ToBuffer(plantImage);

// Check initial image size and validate
const originalSize = buffer.length;
if (originalSize > 500 * 1024 * 1024) { // 500MB limit
  throw new Error('Image too large. Please use an image under 500MB.');
}

// Get image metadata for adaptive processing (uses image-simple to avoid sharp on android-arm64)
const { getImageMetadata } = await import('@/lib/image-simple');
const metadata = await getImageMetadata(buffer);
const originalMegapixels = (metadata.width || 0) * (metadata.height || 0) / 1000000;

// Adaptive compression based on image size and quality requirements
let processingOptions: {
  width?: number;
  height?: number;
  quality?: number;
  format: 'JPEG';
  withoutEnlargement: boolean;
  fastShrinkOnLoad: boolean;
} = {
  format: 'JPEG' as const,
  withoutEnlargement: true,
  fastShrinkOnLoad: false
};

// Smart processing based on original image characteristics
if (originalMegapixels > 20) {
  // Ultra-high resolution images (8K+) - Maintain 90% quality
  processingOptions = {
    ...processingOptions,
    width: 1600,
    height: 1600,
    quality: 90
  };
} else if (originalMegapixels > 8) {
  // High resolution images (4K-8K) - Maintain 90% quality
  processingOptions = {
    ...processingOptions,
    width: 1200,
    height: 1200,
    quality: 90
  };
} else if (originalMegapixels > 2) {
  // Medium resolution images - Maintain 90% quality
  processingOptions = {
    ...processingOptions,
    width: 1000,
    height: 1000,
    quality: 90
  };
} else {
  // Standard resolution images - Maintain 90% quality
  processingOptions = {
    ...processingOptions,
    width: 800,
    height: 800,
    quality: 90
  };
}

// Process image with adaptive settings (uses image-simple to avoid sharp/heic-convert on android-arm64)
const { processImageForVisionModel } = await import('@/lib/image-simple');
const processedImage = await processImageForVisionModel(buffer, processingOptions);

// Calculate compression efficiency
const compressionEfficiency = ((originalSize - processedImage.compressedSize) / originalSize) * 100;

log.info('analyze.image_processed', {
  originalBytes: originalSize,
  originalWidth: metadata.width,
  originalHeight: metadata.height,
  originalMegapixels: Number(originalMegapixels.toFixed(1)),
  processedBytes: processedImage.compressedSize,
  processedWidth: processedImage.metadata.width,
  processedHeight: processedImage.metadata.height,
  compressionEfficiencyPercent: Number(compressionEfficiency.toFixed(1)),
  quality: processingOptions.quality
});

processedImageInfo = {
  originalSize: processedImage.originalSize,
  compressedSize: processedImage.compressedSize,
  dimensions: `${processedImage.metadata.width}x${processedImage.metadata.height}`,
  format: processedImage.metadata.format,
  originalDimensions: `${metadata.width}x${metadata.height}`,
  megapixels: originalMegapixels.toFixed(1),
  qualityLevel: processingOptions.quality,
  compressionEfficiency: compressionEfficiency.toFixed(1),
  isHighResolution: originalMegapixels > 8,
  isUltraHighResolution: originalMegapixels > 20
};

imageBase64ForAI = processedImage.base64;
  return { info: processedImageInfo, base64: imageBase64ForAI as unknown as string };
}

export async function resolveAnalyzeSecondaryImageSource(args: {
  underCanopyImage?: string | null;
  imageFilename?: string | null;
  hasMainImage: boolean;
  log: Logger;
}): Promise<string | null> {
  const { underCanopyImage, imageFilename, hasMainImage, log } = args;
  const plantImage = hasMainImage ? 'present' : null;
let secondaryImageSource: string | null = underCanopyImage || null;
if (!secondaryImageSource && imageFilename && plantImage) {
  try {
    const { findTentFrameByFilename, readTentFrame } = await import('@/lib/plant-images');
    const mainFrame = await findTentFrameByFilename(imageFilename);
    if (mainFrame && mainFrame.view === 'main') {
      const bottomName = mainFrame.filename.replace(/-spectron(\.[^.]+)$/i, '-spectron-bottom$1');
      const bottomFrame = await findTentFrameByFilename(bottomName);
      if (bottomFrame) {
        const { buffer, contentType } = await readTentFrame(bottomFrame.filename);
        // base64ToBuffer downstream requires a data URL (the uploaded
        // underCanopyImage arrives as one; normalizeBase64ImageData
        // produces the same shape for the main image). Raw base64 here
        // threw "Invalid base64 data URL format" and the fallback
        // silently dropped the second view (2026-12-19).
        secondaryImageSource = `data:${contentType};base64,${buffer.toString('base64')}`;
        log.info('analyze.under_canopy_paired', { main: mainFrame.filename, bottom: bottomFrame.filename });
      }
    }
  } catch (pairError) {
    log.warn('analyze.under_canopy_pairing_failed', { error: pairError instanceof Error ? pairError.message : 'unknown' });
  }
}
  return secondaryImageSource;
}

export async function processAnalyzeSecondaryImage(secondaryImageSource: string, log: Logger): Promise<ProcessedAnalyzeImage> {
  let secondaryImageInfo = null;
  let secondaryImageBase64ForAI = null;
const { buffer } = base64ToBuffer(secondaryImageSource);
const { getImageMetadata } = await import('@/lib/image-simple');
const secondaryMetadata = await getImageMetadata(buffer);
const secondaryMegapixels = (secondaryMetadata.width || 0) * (secondaryMetadata.height || 0) / 1000000;
// Same adaptive tiers as the main image pipeline above.
const secondaryOptions = secondaryMegapixels > 20
  ? { width: 1600, height: 1600, quality: 90, format: 'JPEG' as const, withoutEnlargement: true, fastShrinkOnLoad: false }
  : secondaryMegapixels > 8
    ? { width: 1200, height: 1200, quality: 90, format: 'JPEG' as const, withoutEnlargement: true, fastShrinkOnLoad: false }
    : secondaryMegapixels > 2
      ? { width: 1000, height: 1000, quality: 90, format: 'JPEG' as const, withoutEnlargement: true, fastShrinkOnLoad: false }
      : { width: 800, height: 800, quality: 90, format: 'JPEG' as const, withoutEnlargement: true, fastShrinkOnLoad: false };
const { processImageForVisionModel } = await import('@/lib/image-simple');
const processedSecondary = await processImageForVisionModel(buffer, secondaryOptions);
secondaryImageInfo = {
  originalSize: processedSecondary.originalSize,
  compressedSize: processedSecondary.compressedSize,
  dimensions: `${processedSecondary.metadata.width}x${processedSecondary.metadata.height}`,
  format: processedSecondary.metadata.format,
  originalDimensions: `${secondaryMetadata.width}x${secondaryMetadata.height}`
};
secondaryImageBase64ForAI = processedSecondary.base64;
log.info('analyze.under_canopy_processed', { processedBytes: processedSecondary.compressedSize });
  return { info: secondaryImageInfo, base64: secondaryImageBase64ForAI as unknown as string };
}
