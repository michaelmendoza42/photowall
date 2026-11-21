import { useCallback, useEffect, useState } from 'react';
import { leavePinRoute, type PinEntry } from '../../../app/routes.js';
import {
  useChooseCuratorPin,
  useClearVipPin,
  useCurationSession,
  useCuratorLogin,
  useCuratorLogout,
  useSetVipPin,
} from '../../../hooks/useCuration.js';
import type { CurationSessionResponse } from '../../../../../shared/api/curation.js';

const GUEST_PREVIEW_STORAGE_KEY = 'photo-wall.preview-as-guest';

export interface CuratorSession {
  session: CurationSessionResponse | null;
  isCurator: boolean;
  isVip: boolean;
  /** Curating is on and this visitor is the curator. */
  canCurate: boolean;
  /** The curator is previewing the wall as a guest sees it. */
  guestView: boolean;
  onGuestPreviewChange: (on: boolean) => void;
  /** The PIN form the page opened on, until it unlocks. */
  pinEntry: PinEntry | null;
  onLogin: (pin: string) => void;
  onChoosePin: (pin: string, code: string) => void;
  onLogout: () => void;
  onSetVipPin: (pin: string | null) => void;
  loginPending: boolean;
  vipPinPending: boolean;
}

/**
 * Who is looking: the curation session, the PIN forms on the unlisted
 * routes, unlocking and locking, the VIP PIN, and the curator's preview of
 * the wall as a guest.
 */
export function useCuratorSession({
  pinEntryRoute,
  setControlsError,
}: {
  pinEntryRoute: PinEntry | null;
  setControlsError: (message: string | null) => void;
}): CuratorSession {
  // The PIN form only appears on the unlisted curator and VIP routes,
  // which open straight onto it.
  const [pinEntry, setPinEntry] = useState(pinEntryRoute);
  const sessionQuery = useCurationSession();
  const session = sessionQuery.data ?? null;
  const isCurator = session?.curator === true;
  const isVip = session?.vip === true;
  // The curator can preview the wall as a guest sees it while keeping
  // every curator tool. Remembered on this browser.
  const [previewAsGuest, setPreviewAsGuest] = useState(() => readGuestPreview());
  const guestView = isCurator && session?.enabled === true && previewAsGuest;
  const canCurate = isCurator && session?.enabled === true;
  const handleGuestPreviewChange = useCallback((on: boolean) => {
    setPreviewAsGuest(on);
    try {
      window.localStorage.setItem(GUEST_PREVIEW_STORAGE_KEY, on ? '1' : '0');
    } catch {
      // Private mode or blocked storage: the switch still works this visit.
    }
  }, []);

  const curatorLogin = useCuratorLogin();
  const choosePin = useChooseCuratorPin();
  const curatorLogout = useCuratorLogout();
  const setVipPin = useSetVipPin();
  const clearVipPin = useClearVipPin();

  // Once unlocked, leave the PIN route so a reload is the plain wall.
  useEffect(() => {
    if (pinEntry === null || !(isCurator || isVip)) return;
    setPinEntry(null);
    leavePinRoute();
  }, [pinEntry, isCurator, isVip]);

  const handleLogin = useCallback(
    (pin: string) => {
      setControlsError(null);
      curatorLogin.mutate(pin, {
        onError: (err) =>
          setControlsError(
            err.message === 'pin_invalid' ? 'That PIN is not right.' : `Could not unlock: ${err.message}`,
          ),
      });
    },
    [curatorLogin, setControlsError],
  );

  const handleChoosePin = useCallback(
    (pin: string, code: string) => {
      setControlsError(null);
      choosePin.mutate(
        { pin, code },
        {
          onError: (err) =>
            setControlsError(
              err.message === 'setup_code_invalid'
                ? 'That setup code is not right.'
                : `Could not set the PIN: ${err.message}`,
            ),
        },
      );
    },
    [choosePin, setControlsError],
  );

  const handleLogout = useCallback(() => {
    setControlsError(null);
    curatorLogout.mutate(undefined, {
      onError: (err) => setControlsError(`Could not lock: ${err.message}`),
    });
  }, [curatorLogout, setControlsError]);

  const handleSetVipPin = useCallback(
    (pin: string | null) => {
      setControlsError(null);
      const onError = (err: Error) =>
        setControlsError(
          err.message === 'vip_pin_invalid'
            ? 'The VIP PIN needs 4 or more characters.'
            : `Could not change the VIP PIN: ${err.message}`,
        );
      if (pin === null) clearVipPin.mutate(undefined, { onError });
      else setVipPin.mutate(pin, { onError });
    },
    [setVipPin, clearVipPin, setControlsError],
  );

  return {
    session,
    isCurator,
    isVip,
    canCurate,
    guestView,
    onGuestPreviewChange: handleGuestPreviewChange,
    pinEntry,
    onLogin: handleLogin,
    onChoosePin: handleChoosePin,
    onLogout: handleLogout,
    onSetVipPin: handleSetVipPin,
    loginPending: curatorLogin.isPending || choosePin.isPending,
    vipPinPending: setVipPin.isPending || clearVipPin.isPending,
  };
}

function readGuestPreview(): boolean {
  try {
    return window.localStorage.getItem(GUEST_PREVIEW_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}
