import type { AnchorHTMLAttributes, MouseEvent } from 'react';

interface NavLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
  /** Opens the view in place (no router, STACK-2); a modified or middle click keeps the browser's own behaviour. */
  onNavigate: () => void;
}

/** A link to another view of the page (FE-4): a real `href`, followed in place on a plain click. */
export function NavLink({ onNavigate, ...anchor }: NavLinkProps) {
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate();
  };
  return <a {...anchor} onClick={follow} />;
}
