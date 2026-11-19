/**
 * Inline script for <head>: applies the stored or system theme before first paint (no flash).
 * Keep it tiny and dependency-free; it runs before React.
 */
export const THEME_STORAGE_KEY = 'solarhr-theme';
export const DENSITY_STORAGE_KEY = 'solarhr-density';

export const themeScript = `(function(){try{var d=document.documentElement;var s=localStorage.getItem('${THEME_STORAGE_KEY}');var m=window.matchMedia('(prefers-color-scheme: dark)').matches;var t=s==='light'||s==='dark'?s:(m?'dark':'light');d.setAttribute('data-theme',t);d.style.colorScheme=t;var n=localStorage.getItem('${DENSITY_STORAGE_KEY}');if(n==='compact')d.setAttribute('data-density','compact');}catch(e){}})();`;
