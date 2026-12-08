import React from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import routes from './routes';
import { useTheme } from './useNavbarBehavior';
import { NotificationProvider } from './Notifications';

function App() {
  useTheme();
  
  return (
    <BrowserRouter>
      <NotificationProvider>
        <Routes>
          {routes.map(route => (
            <Route
              key={route.path}
              path={route.path}
              element={route.element}
            />
          ))}
        </Routes>
      </NotificationProvider>
    </BrowserRouter>
  );
}

export default App;
