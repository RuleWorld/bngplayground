import React, { Suspense, lazy, useState, useCallback } from 'react';
import { Button } from './ui/Button';

const ShareModal = lazy(() => import('./ShareModal'));

interface ShareButtonProps {
    code: string;
    className?: string;
    modelName?: string | null;
    modelId?: string | null;
    onModelNameChange?: (name: string | null) => void;
}

export const ShareButton: React.FC<ShareButtonProps> = ({ code, className, modelName, modelId, onModelNameChange }) => {
    const [showModal, setShowModal] = useState(false);

    const handleShare = useCallback(() => {
        setShowModal(true);
    }, []);

    const handleClose = useCallback(() => {
        setShowModal(false);
    }, []);

    return (
        <>
            <Button
                variant="subtle"
                onClick={handleShare}
                className={className}
                title="Share this model"
            >
                <svg className="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.368 2.684 3 3 0 00-5.368-2.684z" />
                </svg>
                Share
            </Button>

            {showModal && (
                <Suspense fallback={null}>
                    <ShareModal
                        code={code}
                        modelName={modelName}
                        modelId={modelId}
                        onModelNameChange={onModelNameChange}
                        onClose={handleClose}
                    />
                </Suspense>
            )}
        </>
    );
};
