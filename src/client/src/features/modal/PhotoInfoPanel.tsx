import { usePhotoInfo } from '../../hooks/usePhotoInfo.js';
import { formatExposure, formatFileSize, formatTakenAt, mapsUrl } from './photoInfoFormat.js';

/**
 * The photo view's details: where it is (loosely), when and with what it
 * was taken. Shows only what the server sent, which for guests never
 * includes a location.
 */
export function PhotoInfoPanel({ photoId, viewAsGuest }: { photoId: string; viewAsGuest?: boolean }) {
  const info = usePhotoInfo(photoId, true, viewAsGuest);

  let body;
  if (info.isPending) {
    body = <p className="photo-info__muted">Loading…</p>;
  } else if (info.isError) {
    body = <p className="photo-info__muted">Details aren’t available.</p>;
  } else {
    const d = info.data;
    const taken = d.takenAt ? formatTakenAt(d.takenAt) : null;
    const exposure = formatExposure(d);
    body = (
      <dl className="photo-info__list">
        {d.album && <Row label="Album" value={d.album} testId="photo-info-album" />}
        {taken && <Row label="Taken" value={taken} testId="photo-info-taken" />}
        {d.camera && <Row label="Camera" value={d.camera} testId="photo-info-camera" />}
        {d.lens && <Row label="Lens" value={d.lens} />}
        {exposure && <Row label="Exposure" value={exposure} testId="photo-info-exposure" />}
        <Row
          label="Size"
          value={`${d.width} × ${d.height} · ${formatFileSize(d.fileSize)}`}
          testId="photo-info-size"
        />
        {d.location && (
          <div className="photo-info__row" data-testid="photo-info-location">
            <dt>Location</dt>
            <dd>
              {d.location.latitude.toFixed(5)}, {d.location.longitude.toFixed(5)}{' '}
              <a
                href={mapsUrl(d.location.latitude, d.location.longitude)}
                target="_blank"
                rel="noreferrer noopener"
              >
                Open in maps ↗
              </a>
              <span className="photo-info__note">Only you see this</span>
            </dd>
          </div>
        )}
      </dl>
    );
  }

  return (
    <section
      className="photo-info"
      id="photo-info-panel"
      aria-label="Photo details"
      data-testid="photo-info-panel"
    >
      {body}
    </section>
  );
}

function Row({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="photo-info__row" data-testid={testId}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
