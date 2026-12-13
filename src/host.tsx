import { createContext, useContext, type ComponentType, type ReactNode } from 'react';

type LinkProps = { href: string; className?: string; children: ReactNode };
type Host = { refresh: () => void; Link: ComponentType<LinkProps> };

export const HostContext = createContext<Host>({
  refresh: () => window.location.reload(),
  Link: props => <a {...props} />,
});

export const useHost = () => useContext(HostContext);
