import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import './styles.css'
import { applyColor, storedColor } from './buttonColor'
import { applyTheme, initialTheme } from './theme'

// Before the first render, so that the page does not flash the other theme.
applyTheme(initialTheme())
applyColor(storedColor())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
