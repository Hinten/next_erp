// The standalone recovery document and the error boundaries share these styles.
// The body rule is for the root `error.tsx` boundary on a (legal) route: those
// pages load no Mantine CSS, and legal.css's `body:has(.legal-root)` reset stops
// matching once the boundary replaces the subtree, so without it the
// full-height screen keeps the browser's 8px body margin and scrolls.
export const recoveryStyles = `
  body:has(.erp-recovery) { margin: 0; }
  .erp-recovery {
    color-scheme: light dark;
    --recovery-surface: light-dark(#f8f9fa, #1a1b1e);
    --recovery-text: light-dark(#212529, #f1f3f5);
    --recovery-muted: light-dark(#495057, #ced4da);
    --recovery-link: light-dark(#185a9d, #a5d8ff);
    --recovery-button: #1864ab;
    box-sizing: border-box;
    min-height: 100svh;
    display: grid;
    align-items: center;
    justify-items: center;
    padding: clamp(1.25rem, 5vw, 3rem);
    background: var(--recovery-surface);
    color: var(--recovery-text);
    font: 1rem/1.55 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
  }
  [data-mantine-color-scheme='light'] .erp-recovery { color-scheme: light; }
  [data-mantine-color-scheme='dark'] .erp-recovery { color-scheme: dark; }
  .erp-recovery__content {
    box-sizing: border-box;
    width: min(100%, 34rem);
    border-inline-start: 3px solid var(--recovery-button);
    padding-inline-start: clamp(1rem, 4vw, 2rem);
  }
  .erp-recovery h1 {
    margin: 0;
    font-size: clamp(1.6rem, 4vw, 2.2rem);
    line-height: 1.18;
  }
  .erp-recovery p {
    margin: 0.8rem 0 0;
    color: var(--recovery-muted);
  }
  .erp-recovery__actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem 1.25rem;
    margin: 1.5rem 0 0;
  }
  .erp-recovery a, .erp-recovery__back {
    color: var(--recovery-link);
    font: inherit;
    font-weight: 600;
    text-decoration: underline;
    text-underline-offset: 0.18em;
  }
  .erp-recovery__primary, .erp-recovery__back {
    min-height: 2.75rem;
    cursor: pointer;
    font: inherit;
    font-weight: 600;
  }
  .erp-recovery__primary {
    border: 1px solid transparent;
    border-radius: 0.45rem;
    padding: 0.55rem 1rem;
    background: var(--recovery-button);
    color: #fff;
  }
  .erp-recovery__primary:hover { background: #15558e; }
  .erp-recovery__back {
    border: 0;
    padding: 0;
    background: transparent;
  }
  .erp-recovery :focus-visible {
    outline: 2px solid var(--recovery-link);
    outline-offset: 3px;
  }
`;
