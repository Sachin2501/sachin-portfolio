import React, {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Eye, EyeOff } from 'lucide-react';

/**
 * Reusable drop-in password input with a cross-device accessible Show / Hide eye toggle.
 * - Forwards all native input props and ref (controlled & uncontrolled).
 * - Uses pointer events (`onPointerDown` preventDefault) + single `onClick` toggle so
 *   mouse, touch, pen, and keyboard (Enter/Space) all work without double-toggling or
 *   closing the mobile keyboard.
 * - Restores caret selectionStart/selectionEnd/selectionDirection across type switches.
 * - Auto-hides on form submit, disable, unmount, `visibilitychange` (hidden), and `pagehide`.
 * - Styled via `.password-input-*` rules in `admin.css` with dark/light theme, 44x44 touch
 *   targets, 16px mobile font-size (no iOS zoom), native icon suppression, and forced-colors support.
 */
export const PasswordInput = forwardRef(function PasswordInput(
  {
    className = '',
    wrapperClassName = '',
    disabled = false,
    autoComplete,
    type: _ignoredType,
    ...rest
  },
  forwardedRef
) {
  const [visible, setVisible] = useState(false);
  const [srAnnouncement, setSrAnnouncement] = useState('');
  const internalRef = useRef(null);
  const pendingSelectionRef = useRef(null);

  const setMergedRef = useCallback(
    (node) => {
      internalRef.current = node;
      if (typeof forwardedRef === 'function') {
        forwardedRef(node);
      } else if (forwardedRef && typeof forwardedRef === 'object') {
        forwardedRef.current = node;
      }
    },
    [forwardedRef]
  );

  // Restore caret position right after React updates the input `type` attribute
  useLayoutEffect(() => {
    const saved = pendingSelectionRef.current;
    pendingSelectionRef.current = null;
    if (!saved) return;

    const inputEl = internalRef.current;
    if (!inputEl || document.activeElement !== inputEl) return;

    try {
      inputEl.setSelectionRange(saved.start, saved.end, saved.direction || 'none');
    } catch {
      // Some browsers briefly disallow setSelectionRange during type transitions
    }
  }, [visible]);

  // Auto-hide when disabled
  useEffect(() => {
    if (disabled && visible) {
      pendingSelectionRef.current = null;
      setVisible(false);
      setSrAnnouncement('');
    }
  }, [disabled, visible]);

  // Auto-hide on form submit, background tab (`visibilitychange`), or mobile minimize (`pagehide`)
  useEffect(() => {
    const inputEl = internalRef.current;
    const formEl = inputEl?.closest?.('form') || null;

    const hidePassword = () => {
      pendingSelectionRef.current = null;
      setVisible(false);
      setSrAnnouncement('');
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hidePassword();
      }
    };

    if (formEl) {
      formEl.addEventListener('submit', hidePassword);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', hidePassword);
    }

    return () => {
      if (formEl) {
        formEl.removeEventListener('submit', hidePassword);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', hidePassword);
      }
    };
  }, []);

  const handleTogglePointerDown = useCallback((e) => {
    // Keep input focused and prevent mobile keyboard flicker/close across mouse, touch, and pen
    e.preventDefault();
  }, []);

  const handleToggleClick = useCallback(() => {
    const inputEl = internalRef.current;
    if (inputEl && document.activeElement === inputEl) {
      try {
        pendingSelectionRef.current = {
          start: inputEl.selectionStart,
          end: inputEl.selectionEnd,
          direction: inputEl.selectionDirection || 'none',
        };
      } catch {
        pendingSelectionRef.current = null;
      }
    } else {
      pendingSelectionRef.current = null;
    }

    setVisible((prev) => {
      const next = !prev;
      setSrAnnouncement(next ? 'Password visible' : 'Password hidden');
      return next;
    });
  }, []);

  const inputClassName = className
    ? `password-input-field ${className}`
    : 'password-input-field';
  const containerClassName = wrapperClassName
    ? `password-input-wrapper ${wrapperClassName}`
    : 'password-input-wrapper';

  const toggleLabel = visible ? 'Hide password' : 'Show password';

  return (
    <div className={containerClassName}>
      <input
        {...rest}
        ref={setMergedRef}
        type={visible ? 'text' : 'password'}
        autoComplete={autoComplete}
        disabled={disabled}
        className={inputClassName}
      />
      <button
        type="button"
        className="password-input-toggle-btn"
        onPointerDown={handleTogglePointerDown}
        onClick={handleToggleClick}
        aria-label={toggleLabel}
        aria-pressed={visible}
        title={toggleLabel}
        disabled={disabled}
      >
        {visible ? (
          <EyeOff size={18} stroke="currentColor" aria-hidden="true" />
        ) : (
          <Eye size={18} stroke="currentColor" aria-hidden="true" />
        )}
      </button>
      <span className="password-input-sr-only" role="status" aria-live="polite">
        {srAnnouncement}
      </span>
    </div>
  );
});

export default PasswordInput;
