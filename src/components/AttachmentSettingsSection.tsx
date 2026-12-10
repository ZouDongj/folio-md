import React from 'react';
import { FolderOpen, RotateCcw } from 'lucide-react';
import { getMessages } from '../lib/i18n';
import type { Language } from '../types';

interface AttachmentSettingsSectionProps {
  language: Language;
  attachmentDir: string | null;
  onPickAttachmentDir: () => void;
  onClearAttachmentDir: () => void;
  onOpenAttachmentDir: () => void;
}

export const AttachmentSettingsSection: React.FC<AttachmentSettingsSectionProps> = ({
  language,
  attachmentDir,
  onPickAttachmentDir,
  onClearAttachmentDir,
  onOpenAttachmentDir,
}) => {
  const msg = getMessages(language);
  const t = msg.appearance;

  return (
    <div className="popover-section attachment-settings-section">
      <div className="popover-label">{t.attachmentDirTitle}</div>
      <div
        className={`attachment-dir-box ${attachmentDir ? 'is-configured' : ''}`}
        data-attachment-dir={attachmentDir || ''}
        title={attachmentDir || t.attachmentDirDefaultHint}
      >
        <span className="attachment-dir-path">
          {attachmentDir || t.attachmentDirUnset}
        </span>
      </div>
      <div className="attachment-dir-actions">
        <button
          type="button"
          className="choice-btn attachment-dir-btn"
          data-action="pick-attachment-dir"
          onClick={onPickAttachmentDir}
        >
          <FolderOpen size={12.5} strokeWidth={1.75} />
          <span>{attachmentDir ? t.attachmentDirChange : t.attachmentDirChoose}</span>
        </button>
        {attachmentDir && (
          <>
            <button
              type="button"
              className="choice-btn attachment-dir-btn"
              data-action="open-attachment-dir"
              onClick={onOpenAttachmentDir}
            >
              <span>{t.attachmentDirOpen}</span>
            </button>
            <button
              type="button"
              className="choice-btn attachment-dir-btn"
              data-action="clear-attachment-dir"
              onClick={onClearAttachmentDir}
              title={t.attachmentDirResetTitle}
            >
              <RotateCcw size={11.5} strokeWidth={1.75} />
              <span>{t.attachmentDirReset}</span>
            </button>
          </>
        )}
      </div>
      <p className="attachment-dir-hint">
        {attachmentDir ? t.attachmentDirActiveHint : t.attachmentDirDefaultHint}
      </p>
    </div>
  );
};
