import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Same stylesheets, same order as the legacy reception/cashier screens, so migrated screens look identical.
import '../../apps/web/assets/css/tokens.css';
import '../../apps/web/assets/css/dashboard.css';
import '../../apps/web/assets/css/forms.css';
import '../../apps/web/assets/css/theme.css';
import '../../apps/web/assets/css/components.css';
import './app.css';
import { App } from './App';
import { initTheme } from './lib/theme';

initTheme();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
