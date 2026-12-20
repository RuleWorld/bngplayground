import React, { Suspense, lazy } from 'react';
import type { DesignerPanelProps } from './DesignerPanelContent';

const LazyDesignerPanelContent = lazy(() =>
  import('./DesignerPanelContent').then((module) => ({ default: module.DesignerPanelContent })),
);

export const DesignerPanel: React.FC<DesignerPanelProps> = (props) => (
  <Suspense
    fallback={
      <div
        role="status"
        className="flex h-full items-center justify-center rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
      >
        Loading Bio-Designer…
      </div>
    }
  >
    <LazyDesignerPanelContent {...props} />
  </Suspense>
);
