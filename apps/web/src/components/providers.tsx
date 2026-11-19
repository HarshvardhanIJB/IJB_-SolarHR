'use client';

import { MotionProvider, ThemeProvider, TooltipProvider } from '@solarhr/ui';
import type { ReactNode } from 'react';
import { TRPCProvider } from '../trpc/client';

/** Client providers for every page: theme + density, motion, tooltips, API. */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <MotionProvider>
        <TooltipProvider>
          <TRPCProvider>{children}</TRPCProvider>
        </TooltipProvider>
      </MotionProvider>
    </ThemeProvider>
  );
}
