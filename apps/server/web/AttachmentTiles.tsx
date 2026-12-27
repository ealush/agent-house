import { memo } from 'react';
import { Icon } from './icons.tsx';
import type { Attachment } from './attachmentText.ts';

export const AttachmentTiles = memo(function AttachmentTiles({ files, onRemove, onOpen }: { files: Attachment[]; onRemove: (id: number) => void; /** A tile pressed: its file. */ onOpen?: (id: number) => void }) {
  if (!files.length) return null;
  return (
    <div className="composer-files">
      {files.map((f) => (
        <div key={f.id} className={`composer-file ${f.image ? 'image' : ''} ${f.path ? '' : 'uploading'}`} title={f.path ?? `Uploading ${f.name}…`}>
          <button type="button" className="composer-file-open" aria-label={`Open ${f.name}`} disabled={!onOpen} onClick={() => onOpen?.(f.id)}>
            {f.image ? (
              f.src && <img src={f.src} alt="" />
            ) : (
              <>
                {/* A file, not the Files tab's folder. */}
                <Icon name="file" size={16} />
                <span className="composer-file-name">{f.name}</span>
              </>
            )}
          </button>
          {!f.path && <span className="upload-ring composer-file-ring" style={{ '--upload': f.progress ?? 0 } as React.CSSProperties} role="progressbar" aria-label={`Uploading ${f.name}`} aria-valuenow={Math.round((f.progress ?? 0) * 100)} />}
          <button type="button" className="composer-file-remove" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => onRemove(f.id)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
});
