import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource/inter/index.css';
import '@fontsource/outfit/index.css';
import '@fontsource/plus-jakarta-sans/index.css';
import { ThemeProvider } from '@mui/material/styles';
import App from './App';
import theme from './theme';

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <React.StrictMode>
    <ThemeProvider theme={theme}>
      <App />
    </ThemeProvider>
  </React.StrictMode>
);