import { Suspense, lazy, useState } from 'react';
import { Providers } from './app/Providers.js';
import { currentRoute } from './app/routes.js';
import { WallShell } from './features/wall/WallShell.js';

// The hall pulls in three.js, so it loads only when someone opens it.
const PhotoHall = lazy(() =>
  import('./features/hall/PhotoHall.js').then((module) => ({ default: module.PhotoHall })),
);

export function App(): JSX.Element {
  // Read once, as the page loaded: the wall rewrites its own address
  // (leaving a PIN route, dropping a share link) without changing view.
  const [route] = useState(currentRoute);
  return (
    <Providers>
      {route.view === 'hall' ? (
        <Suspense fallback={null}>
          <PhotoHall />
        </Suspense>
      ) : (
        <WallShell pinEntryRoute={route.pinEntry} shareId={route.shareId} />
      )}
    </Providers>
  );
}
