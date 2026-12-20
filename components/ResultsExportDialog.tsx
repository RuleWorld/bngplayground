import React, { Suspense, lazy, useState } from 'react';
import type { ResultsExportDescriptor } from '../services/resultsExport';
import { Button } from './ui/Button';

const ResultsExportDialogBody = lazy(() => import('./ResultsExportDialogBody'));

interface ResultsExportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  descriptor: ResultsExportDescriptor;
}

interface ResultsExportControlProps {
  descriptor?: ResultsExportDescriptor;
  getDescriptor?: () => Promise<ResultsExportDescriptor | null> | ResultsExportDescriptor | null;
  analysisType?: string;
  label?: string;
  className?: string;
}

export const ResultsExportDialog: React.FC<ResultsExportDialogProps> = ({ isOpen, onClose, descriptor }) => {
  if (!isOpen) return null;
  return (
    <Suspense fallback={null}>
      <ResultsExportDialogBody isOpen={isOpen} onClose={onClose} descriptor={descriptor} />
    </Suspense>
  );
};

export const ResultsExportControl: React.FC<ResultsExportControlProps> = ({
  descriptor,
  getDescriptor,
  analysisType,
  label = 'Export',
  className,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [resolvedDescriptor, setResolvedDescriptor] = useState<ResultsExportDescriptor | null>(null);

  const activeDescriptor = descriptor ?? resolvedDescriptor;
  const resolvedLabelType = analysisType ?? descriptor?.analysisType ?? 'results';

  const handleOpen = async () => {
    if (descriptor) {
      setIsOpen(true);
      return;
    }
    if (!getDescriptor) return;
    try {
      const next = await getDescriptor();
      if (!next) return;
      setResolvedDescriptor(next);
      setIsOpen(true);
    } catch (err) {
      console.error('Failed to prepare export dialog:', err);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        className={`whitespace-nowrap shrink-0 ${className ?? ''}`}
        onClick={() => { void handleOpen(); }}
        aria-haspopup="dialog"
        aria-label={`${label} ${resolvedLabelType}`}
      >
        📥 {label}
      </Button>
      {isOpen && activeDescriptor && (
        <ResultsExportDialog
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          descriptor={activeDescriptor}
        />
      )}
    </>
  );
};
