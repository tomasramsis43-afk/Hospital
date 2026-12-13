import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Screen } from './Screen';
import '../../styles/common.css';
import './screen.css';

createRoot(document.getElementById('root')!).render(<StrictMode><Screen /></StrictMode>);
