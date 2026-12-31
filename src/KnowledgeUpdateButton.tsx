import { useMobileInterface } from './mobile';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { useTestWorkspace } from './TestWorkspace';
import './knowledge-update-button.css';

export default function KnowledgeUpdateButton({ children, className = '', contribution = true, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { children?: ReactNode; contribution?: boolean }) {
  const { developerMode } = useTestWorkspace();
  const mobile = useMobileInterface();
  const credited = developerMode && contribution;
  // Only the default EDIT launcher is desktop-only. Preserve feedback and open forms.
  if (mobile && type === 'button' && children == null) return null;
  return <button {...props} type={type} aria-description={credited ? 'CONTRIBUTION +1' : undefined}
    className={`button ${credited ? 'knowledge-update-button ui-button--contribution' : 'secondary'} ${className}`}>
    {credited ? <span className="contribution-action-labels">
      <span className="contribution-action-label">{children ?? (type === 'submit' ? 'SAVE' : 'EDIT')}</span>
      <span className="contribution-action-hint" aria-hidden="true">CONTRIBUTION +1</span>
    </span> : children ?? (type === 'submit' ? 'SAVE' : 'EDIT')}
  </button>;
}
