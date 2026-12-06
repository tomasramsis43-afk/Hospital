import { useEffect, useState, type ComponentType } from 'react';
import { ToastProvider } from './components/Toast';
import { session } from './lib/session';
import { Home } from './screens/Home';
import { Components } from './screens/Components';

// Tiny hash router (#/, #/components). A real router comes with the first migrated screen.
const routes: Record<string, ComponentType> = {
  '/': Home,
  '/components': Components
};

function currentPath() {
  return location.hash.replace(/^#/, '') || '/';
}

export function App() {
  const [path, setPath] = useState(currentPath());
  useEffect(() => {
    const onChange = () => setPath(currentPath());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  // The component showcase needs no login (handy in `npm run dev`, where sessionStorage is a different origin).
  if (path !== '/components' && !session.token) {
    location.href = '/screens/login/';
    return <></>;
  }

  const Screen = routes[path] || Home;
  return (
    <ToastProvider>
      <Screen />
    </ToastProvider>
  );
}
