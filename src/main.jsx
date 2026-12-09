import { createRoot } from 'react-dom/client';
import { AuthProvider } from './auth.jsx';
import App from './app/App.jsx';
import './style.css';

createRoot(document.getElementById('root')).render(
  <AuthProvider>
    <App />
  </AuthProvider>,
);
