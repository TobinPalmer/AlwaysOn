import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { settings } from '$lib/core/settings.svelte';

settings.apply();

// iOS: enables :active styles on touch
document.addEventListener('touchstart', () => {}, { passive: true });

mount(App, { target: document.getElementById('app')! });

if ('serviceWorker' in navigator && import.meta.env.PROD && !navigator.webdriver && !sessionStorage.getItem('ao.mock')) {
  addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        // a new version waiting → activate on next launch (never interrupt the user mid-task)
        reg.addEventListener('updatefound', () => {
          const w = reg.installing;
          w?.addEventListener('statechange', () => {
            if (w.state === 'installed' && navigator.serviceWorker.controller) w.postMessage('skip-waiting');
          });
        });
      })
      .catch(() => {});
  });
}
