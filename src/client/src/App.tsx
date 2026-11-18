import { Suspense, lazy } from 'react';
import { Providers } from './app/Providers.js';
import { WallShell } from './features/wall/WallShell.js';

// The hall pulls in three.js, so it loads only when someone opens it.
const PhotoHall = lazy(() =>
  import('./features/hall/PhotoHall.js').then((module) => ({ default: module.PhotoHall })),
);

function isHallPath(): boolean {
  return window.location.pathname.replace(/\/+$/, '') === '/hall';
}

export function App(): JSX.Element {
  return (
    <Providers>
      {isHallPath() ? (
        <Suspense fallback={null}>
          <PhotoHall />
        </Suspense>
      ) : (
        <WallShell />
      )}
    </Providers>
  );
}
