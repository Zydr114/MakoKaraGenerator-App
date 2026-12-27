import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installTheme } from './theme/theme-store';
import './theme/editor.css';
import { IconProvider } from './ui/Icon';
import { App } from './App';

installTheme();

const root = document.getElementById('root');
if (!root) throw new Error('找不到 #root 挂载点。');

createRoot(root).render(
  <StrictMode>
    <IconProvider><App /></IconProvider>
  </StrictMode>,
);
