// Fetches and decodes a walk's photos off the main thread (see
// wallWalkScene), handing back each one ready to draw, so the walk's busy
// main thread only has to take the decoded image.

export interface PhotoLoadRequest {
  id: number;
  src: string;
}

export type PhotoLoadReply = { id: number; bitmap: ImageBitmap } | { id: number; bitmap: null };

const scope = self as unknown as {
  addEventListener: (type: 'message', listener: (event: MessageEvent<PhotoLoadRequest>) => void) => void;
  postMessage: (reply: PhotoLoadReply, transfer?: Transferable[]) => void;
};

scope.addEventListener('message', (event) => {
  const { id, src } = event.data;
  void (async () => {
    try {
      const response = await fetch(src);
      if (!response.ok) throw new Error(String(response.status));
      const bitmap = await createImageBitmap(await response.blob(), { imageOrientation: 'flipY' });
      scope.postMessage({ id, bitmap }, [bitmap]);
    } catch {
      scope.postMessage({ id, bitmap: null });
    }
  })();
});
