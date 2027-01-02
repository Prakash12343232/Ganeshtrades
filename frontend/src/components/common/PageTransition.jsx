import { useLocation } from 'react-router-dom';

/**
 * Wraps route outlet/content in a subtle CSS fade/slide transition keyed by pathname.
 * Respects `prefers-reduced-motion` via `.gt-page-transition` in index.css.
 */
export default function PageTransition({ children, className = '' }) {
  const location = useLocation();
  return (
    <div key={location.pathname} className={`gt-page-transition ${className}`}>
      {children}
    </div>
  );
}
