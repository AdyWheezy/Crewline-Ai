import './styles/app.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { queries } from './state/hooks.ts';

createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={queries}><App /></QueryClientProvider></StrictMode>);
