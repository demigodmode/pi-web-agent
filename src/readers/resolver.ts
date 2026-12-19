import type { ResearchFetchInput, WebFetchResponse } from '../types.js';
import type { SpecialContentReader } from './types.js';

type ResolverDeps = {
  readers: SpecialContentReader[];
  fallback: (input: ResearchFetchInput) => Promise<WebFetchResponse>;
};

export function createSpecialContentResolver({ readers, fallback }: ResolverDeps) {
  return async function resolve(input: ResearchFetchInput): Promise<WebFetchResponse> {
    // Local files only come through the pasted-question path (local-pdf.ts). A page or search link never gets here.
    if (/^file:/i.test(input.url)) {
      return { status: 'error', url: input.url, metadata: { method: 'http', cacheHit: false }, error: { code: 'LOCAL_FILE_REFUSED', message: 'Local files are only read when pasted into the question.' } };
    }
    const matched = readers.find((reader) => reader.canHandle(input.url));
    if (matched) {
      return matched.read(input.url, input.signal);
    }

    const response = await fallback(input);
    if (response.status === 'unsupported' && response.metadata.contentType) {
      const byContentType = readers.find((reader) => reader.canHandleContentType?.(response.metadata.contentType!));
      if (byContentType) {
        return byContentType.read(input.url, input.signal);
      }
    }
    return response;
  };
}
