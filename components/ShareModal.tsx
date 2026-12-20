import React, { useState, useCallback, useId, useMemo, useEffect } from 'react';
import { Button } from './ui/Button';
import { generateShareUrl } from '../src/utils/shareUrl';

interface ShareModalProps {
    code: string;
    modelName?: string | null;
    modelId?: string | null;
    onModelNameChange?: (name: string | null) => void;
    onClose: () => void;
}

const ShareModal: React.FC<ShareModalProps> = ({
    code,
    modelName,
    modelId,
    onModelNameChange,
    onClose,
}) => {
    const [copied, setCopied] = useState(false);
    const [nameInput, setNameInput] = useState(modelName ?? '');
    const [prevModelName, setPrevModelName] = useState(modelName);

    if (modelName !== prevModelName) {
        setPrevModelName(modelName);
        setNameInput(modelName ?? '');
    }

    const titleId = useId();
    const nameInputId = useId();
    const shareUrlId = useId();
    const embedCodeId = useId();

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                onClose();
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [onClose]);

    const shareUrl = useMemo(() => {
        return generateShareUrl(code, {
            name: nameInput.trim() || undefined,
            modelId: modelId ?? undefined,
        });
    }, [code, nameInput, modelId]);

    const handleCopy = useCallback(async () => {
        try {
            await navigator.clipboard.writeText(shareUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch (err) {
            console.error('Failed to copy:', err);
        }
    }, [shareUrl]);

    const embedCode = `<iframe src="${shareUrl}" width="100%" height="600" frameborder="0"></iframe>`;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={onClose}>
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                className="bg-white dark:bg-slate-900 dark:bg-slate-800 rounded-lg shadow-xl max-w-lg w-full mx-4 p-6"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex justify-between items-center mb-4">
                    <h2 id={titleId} className="text-lg font-semibold text-slate-800 dark:text-slate-100">
                        Share Model
                    </h2>
                    <button
                        onClick={onClose}
                        className="text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                        aria-label="Close share modal"
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <div className="space-y-4">
                    <div>
                        <label htmlFor={nameInputId} className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                            Model Name (optional)
                        </label>
                        <input
                            id={nameInputId}
                            type="text"
                            value={nameInput}
                            onChange={(e) => {
                                const value = e.target.value;
                                setNameInput(value);
                                onModelNameChange?.(value.trim() ? value : null);
                            }}
                            placeholder="e.g., My custom model"
                            className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-900 dark:bg-slate-700 border border-slate-200 dark:border-slate-700 dark:border-slate-600 rounded-md text-slate-700 dark:text-slate-200"
                        />
                        <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                            Set a custom name for sharing and embeds.
                        </p>
                    </div>

                    <div>
                        <label htmlFor={shareUrlId} className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                            Shareable Link
                        </label>
                        <div className="flex gap-2">
                            <input
                                id={shareUrlId}
                                type="text"
                                readOnly
                                value={shareUrl}
                                className="flex-1 px-3 py-2 text-sm bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-700 border border-slate-200 dark:border-slate-700 dark:border-slate-600 rounded-md text-slate-700 dark:text-slate-200 truncate"
                                onClick={(e) => (e.target as HTMLInputElement).select()}
                                onFocus={(e) => e.target.select()}
                            />
                            <Button onClick={handleCopy} variant={copied ? 'primary' : 'subtle'} aria-live="polite">
                                {copied ? 'Copied!' : 'Copy'}
                            </Button>
                        </div>
                        <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                            Anyone with this link can view and run this model.
                        </p>
                    </div>

                    <div>
                        <label htmlFor={embedCodeId} className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                            Embed Code
                        </label>
                        <textarea
                            id={embedCodeId}
                            readOnly
                            value={embedCode}
                            rows={2}
                            className="w-full px-3 py-2 text-sm bg-slate-100 dark:bg-slate-800/50 dark:bg-slate-700 border border-slate-200 dark:border-slate-700 dark:border-slate-600 rounded-md text-slate-700 dark:text-slate-200 font-mono"
                            onClick={(e) => (e.target as HTMLTextAreaElement).select()}
                            onFocus={(e) => e.target.select()}
                        />
                        <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                            Paste this into your website to embed the simulator.
                        </p>
                    </div>

                    {shareUrl.length > 2000 && (
                        <div className="p-3 bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-700 rounded-md">
                            <p className="text-sm text-amber-800 dark:text-amber-300">
                                ⚠️ This URL is very long ({(shareUrl.length / 1024).toFixed(1)} KB).
                                Some browsers may not support URLs over 2KB. Consider using a URL shortener.
                            </p>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default ShareModal;
