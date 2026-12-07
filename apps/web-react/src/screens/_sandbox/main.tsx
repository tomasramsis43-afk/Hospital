import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../styles/base.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <main className="panel" style={{ margin: 24 }}>
      <h1>web-react</h1>
      <p className="muted">بيئة التجربة. الشاشات الحقيقية تضاف في screens/&lt;name&gt;/.</p>
    </main>
  </StrictMode>
);
