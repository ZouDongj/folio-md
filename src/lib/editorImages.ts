export interface SavedEditorImage {
  relativePath: string;
  absolutePath: string;
  fileName: string;
  alt: string;
}

export interface EditorImageInput {
  file?: File;
  sourcePath?: string;
  fileName?: string;
  mimeType?: string;
}

const IMAGE_FILE_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|avif|svg)$/i;

export function isImageFilePath(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  return IMAGE_FILE_EXT_RE.test(filePath.trim());
}

export function isImageFile(file: { name?: string; type?: string } | null | undefined): boolean {
  if (!file) return false;
  if (typeof file.type === 'string' && file.type.toLowerCase().startsWith('image/')) {
    return true;
  }
  return isImageFilePath(file.name);
}

/**
 * Extracts image File objects from a ClipboardEvent or DragEvent DataTransfer without duplicating
 * items that appear in both `dataTransfer.files` and `dataTransfer.items`.
 */
export function extractImageFilesFromDataTransfer(
  dt: DataTransfer | null | undefined
): File[] {
  if (!dt) return [];
  const files: File[] = [];

  if (dt.files && dt.files.length > 0) {
    for (const file of Array.from(dt.files)) {
      if (isImageFile(file)) {
        files.push(file);
      }
    }
  }

  if (files.length === 0 && dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file' && item.type.toLowerCase().startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }

  return files;
}

/**
 * Escapes `\`, `[`, and `]` in Markdown image alt text in exact order so filenames or alt strings
 * containing square brackets or trailing backslashes never break Markdown image syntax.
 */
export function escapeMarkdownImageAlt(alt: string): string {
  return alt.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

/**
 * Formats a Markdown image snippet, wrapping paths with spaces/parentheses in `<...>` per CommonMark.
 */
export function formatMarkdownImage(relativePath: string, alt = ''): string {
  const safeAlt = escapeMarkdownImageAlt(alt.replace(/[\r\n]+/g, ' ').trim());
  const formattedSrc = /[\s()<>]/.test(relativePath) ? `<${relativePath}>` : relativePath;
  return `![${safeAlt}](${formattedSrc})`;
}

/**
 * Builds the local folio-file:// URL used inside TipTap WYSIWYG previews for immediate rendering.
 */
export function toFolioFileUrl(absolutePath: string): string {
  return `folio-file://local?path=${encodeURIComponent(absolutePath)}`;
}
