import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/source-serif-4';
import '@fontsource-variable/figtree';
import '@fontsource-variable/jetbrains-mono';
import 'katex/dist/katex.min.css';
import './styles/tokens.css';
import './styles/app.css';
import './styles/markdown.css';
import App from './components/App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
