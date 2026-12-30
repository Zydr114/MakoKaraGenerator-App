import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installTheme } from './theme/theme-store';
import { installLocale } from './i18n';
import './theme/editor.css';
import { SkinProvider } from './theme/SkinProvider';
import { App } from './App';

installTheme();
installLocale();

const root = document.getElementById('root');
if (!root) throw new Error('找不到 #root 挂载点。');

createRoot(root).render(
  <StrictMode>
    <SkinProvider><App /></SkinProvider>
  </StrictMode>,
);
