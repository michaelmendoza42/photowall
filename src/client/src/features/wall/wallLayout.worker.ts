// Lays out a wall off the main thread (see useRadialWallLayout), so a walk
// between galleries keeps moving while a big album lays out.

import { buildWallLayout } from '../layout/wallLayout.js';

export interface WallLayoutRequest {
  id: number;
  input: Parameters<typeof buildWallLayout>[0];
}

export interface WallLayoutReply {
  id: number;
  layout: ReturnType<typeof buildWallLayout>;
}

const scope = self as unknown as {
  addEventListener: (type: 'message', listener: (event: MessageEvent<WallLayoutRequest>) => void) => void;
  postMessage: (reply: WallLayoutReply) => void;
};

scope.addEventListener('message', (event) => {
  const { id, input } = event.data;
  scope.postMessage({ id, layout: buildWallLayout(input) });
});
