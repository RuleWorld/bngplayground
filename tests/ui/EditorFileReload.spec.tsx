// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { EditorPanel } from '../../components/EditorPanel';

vi.mock('../../components/MonacoEditor', () => ({
  default: ({ value }: { value?: string }) => <textarea data-testid="mock-editor" readOnly value={value ?? ''} />,
}));

vi.mock('../../components/ExampleGalleryModal', () => ({
  ExampleGalleryModal: () => null,
}));

vi.mock('../../components/BioModelsImportModal', () => ({
  BioModelsImportModal: () => null,
}));

afterEach(() => {
  cleanup();
});

describe('EditorPanel same-.bngl file reload', () => {
  it('clears file input value after loading a .bngl file so the same file can be reloaded', async () => {
    const onLoadCode = vi.fn();
    const onParse = vi.fn().mockResolvedValue(null);

    const { getByTestId } = render(
      <EditorPanel
        code="begin model\nend model"
        onCodeChange={vi.fn()}
        onLoadCode={onLoadCode}
        onParse={onParse}
        onSimulate={vi.fn()}
        isSimulating={false}
        modelExists={false}
        validationWarnings={[]}
        editorMarkers={[]}
      />
    );

    const input = getByTestId('editor-load-input') as HTMLInputElement;
    const file = new File(['begin model\nbegin parameters\n  kf 1\nend parameters\nend model\n'], 'same.bngl', {
      type: 'text/plain',
    });

    fireEvent.change(input, { target: { files: [file] } });
    expect(input.value).toBe('');

    await waitFor(() => {
      expect(onLoadCode).toHaveBeenCalledTimes(1);
    });

    // Re-uploading the exact same file triggers onLoadCode a second time
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => {
      expect(onLoadCode).toHaveBeenCalledTimes(2);
    });
  });
});
