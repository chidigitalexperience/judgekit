import { useState, type ReactNode } from 'react';
import { Copy } from './Copy';

type Props = {
  name: string;
  email: string;
  info: ReactNode;
  draft: { subject: string; body: string };
  fromAddress: string;
  actionLabel: string;
  onMark: () => void;
};

/** One email for a chair to copy into Outlook, with a button to record that it went. */
export function EmailCard({ name, email, info, draft, fromAddress, actionLabel, onMark }: Props) {
  const [show, setShow] = useState(false);
  return (
    <div className="send-card">
      <div className="send-head">
        <div>
          <strong>{name}</strong> <span className="small">{email}</span>
          <div className="small">{info}</div>
        </div>
        <div className="send-actions">
          <button className="link" aria-expanded={show} onClick={() => setShow(!show)}>
            {show ? 'Hide email' : 'Show email'}
          </button>
          <button className="primary" onClick={onMark}>
            {actionLabel}
          </button>
        </div>
      </div>
      <div className="copy-row">
        <Copy text={email} label="Copy address" /> <Copy text={draft.subject} label="Copy subject" /> <Copy text={draft.body} label="Copy body" />
        <span className="small">Send from {fromAddress}</span>
      </div>
      {show && (
        <div className="draft">
          <p className="small">
            <strong>Subject:</strong> {draft.subject}
          </p>
          <pre>{draft.body}</pre>
        </div>
      )}
    </div>
  );
}
