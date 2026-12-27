'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { currentPosition, POSITION_WAIT_SECONDS } from './selfie';

/** Reading where the device is, the same for every card that punches: bounded, and known to be running. */
export function useReadPosition() {
  const [locating, setLocating] = useState(false);
  const read = async () => {
    setLocating(true);
    try {
      return await currentPosition();
    } finally {
      setLocating(false);
    }
  };
  return { locating, read };
}

/** Says that the press is waiting for the location, and for how long at most. */
export function LocationWait({ waiting }: { waiting: boolean }) {
  const t = useTranslations('attendance.punch');
  if (!waiting) return null;
  return (
    <p role="status" className="text-callout text-text-2">
      {t('waitingForLocation', { seconds: POSITION_WAIT_SECONDS })}
    </p>
  );
}
