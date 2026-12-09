import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Approvals } from './Approvals';
import './approvals.css';

createRoot(document.getElementById('root')!).render(<StrictMode><Approvals /></StrictMode>);
