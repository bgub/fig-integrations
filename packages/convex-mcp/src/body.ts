export class RequestTooLarge extends Error {}

// Bound retained bytes even when Content-Length is absent or dishonest.
export async function readRequestText(request: Request, limit = 100_000) {
  if (Number(request.headers.get("content-length")) > limit) {
    await request.body?.cancel();
    throw new RequestTooLarge("Request too large");
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new RequestTooLarge("Request too large");
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}
