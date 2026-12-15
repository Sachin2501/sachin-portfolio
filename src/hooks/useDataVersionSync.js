import { useEffect, useRef } from 'react';
import { buildApiUrl } from '../config/api.js';

export const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const ACTIVITY_EVENTS = ['mousemove', 'keydown', 'scroll', 'touchstart', 'click'];

let sharedLastActivityAt = Date.now();
let sharedListenersAttached = false;
const idleResumeSubscribers = new Set();

function handleSharedUserActivity() {
  const now = Date.now();
  const wasIdle = now - sharedLastActivityAt >= IDLE_TIMEOUT_MS;
  sharedLastActivityAt = now;
  if (wasIdle) {
    idleResumeSubscribers.forEach((callback) => {
      try {
        callback();
      } catch {
        // ignore subscriber errors
      }
    });
  }
}

function attachSharedActivityListeners() {
  if (sharedListenersAttached || typeof window === 'undefined') return;
  sharedListenersAttached = true;
  sharedLastActivityAt = Date.now();
  ACTIVITY_EVENTS.forEach((eventName) => {
    window.addEventListener(eventName, handleSharedUserActivity, { passive: true });
  });
}

function detachSharedActivityListenersIfUnused() {
  if (!sharedListenersAttached || idleResumeSubscribers.size > 0 || typeof window === 'undefined') {
    return;
  }
  sharedListenersAttached = false;
  ACTIVITY_EVENTS.forEach((eventName) => {
    window.removeEventListener(eventName, handleSharedUserActivity);
  });
}

export function isUserIdle(idleTimeoutMs = IDLE_TIMEOUT_MS) {
  return Date.now() - sharedLastActivityAt >= idleTimeoutMs;
}

export function markUserActive() {
  sharedLastActivityAt = Date.now();
}

export function subscribeUserIdleResume(onResume) {
  if (typeof window === 'undefined' || typeof onResume !== 'function') {
    return () => {};
  }
  idleResumeSubscribers.add(onResume);
  attachSharedActivityListeners();
  return () => {
    idleResumeSubscribers.delete(onResume);
    detachSharedActivityListenersIfUnused();
  };
}

/**
 * Lightweight version-based sync hook for serverless deployments.
 * Polls GET /api/version only while document.visibilityState === 'visible'
 * and the user has been active within the last 5 minutes.
 * Pauses on hidden tabs or after 5 minutes of inactivity, checks immediately
 * on visibilitychange or resumed activity, uses exponential backoff on errors,
 * and calls onChange(v) whenever v changes.
 */
export function useDataVersionSync(
  onChange,
  {
    intervalMs = 60000,
    enabled = true,
    triggerOnInitial = false,
    idleTimeoutMs = IDLE_TIMEOUT_MS,
  } = {}
) {
  const onChangeRef = useRef(onChange);
  const lastVersionRef = useRef(null);
  const errorCountRef = useRef(0);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;

    let isUnmounted = false;
    let timerId = null;
    let activeController = null;
    let isChecking = false;

    const clearTimer = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
    };

    const getNextDelay = () => {
      if (errorCountRef.current <= 0) return intervalMs;
      const backoff = intervalMs * Math.pow(2, Math.min(errorCountRef.current, 4));
      return Math.min(backoff, Math.max(intervalMs * 8, 120000));
    };

    const scheduleNext = () => {
      clearTimer();
      if (isUnmounted) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      if (isUserIdle(idleTimeoutMs)) {
        return;
      }
      timerId = setTimeout(() => {
        checkVersion();
      }, getNextDelay());
    };

    const checkVersion = async () => {
      if (isUnmounted || isChecking) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      if (isUserIdle(idleTimeoutMs)) {
        clearTimer();
        return;
      }

      isChecking = true;
      clearTimer();

      try {
        activeController = new AbortController();
        const res = await fetch(buildApiUrl('/api/version'), {
          method: 'GET',
          signal: activeController.signal,
        });

        if (!res.ok) {
          throw new Error(`Version check failed (${res.status})`);
        }

        const data = await res.json();
        const nextVersion = data?.v;

        errorCountRef.current = 0;

        if (nextVersion !== undefined && nextVersion !== null) {
          const prevVersion = lastVersionRef.current;
          if (prevVersion === null) {
            lastVersionRef.current = nextVersion;
            if (triggerOnInitial && typeof onChangeRef.current === 'function') {
              onChangeRef.current(nextVersion);
            }
          } else if (String(nextVersion) !== String(prevVersion)) {
            lastVersionRef.current = nextVersion;
            if (typeof onChangeRef.current === 'function') {
              onChangeRef.current(nextVersion);
            }
          }
        }
      } catch (err) {
        if (err?.name !== 'AbortError') {
          errorCountRef.current = Math.min(errorCountRef.current + 1, 6);
          if (
            lastVersionRef.current === null &&
            triggerOnInitial &&
            typeof onChangeRef.current === 'function'
          ) {
            // Ensure initial data load still runs if /api/version is temporarily unreachable
            onChangeRef.current(null);
          }
        }
      } finally {
        activeController = null;
        isChecking = false;
        scheduleNext();
      }
    };

    const handleVisibilityChange = () => {
      if (isUnmounted) return;
      if (document.visibilityState === 'visible') {
        markUserActive();
        checkVersion();
      } else {
        clearTimer();
        if (activeController) {
          try {
            activeController.abort();
          } catch {
            // ignore
          }
        }
      }
    };

    const unsubscribeIdleResume = subscribeUserIdleResume(() => {
      if (isUnmounted) return;
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        checkVersion();
      }
    });

    document.addEventListener('visibilitychange', handleVisibilityChange);

    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      markUserActive();
      checkVersion();
    }

    return () => {
      isUnmounted = true;
      clearTimer();
      unsubscribeIdleResume();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (activeController) {
        try {
          activeController.abort();
        } catch {
          // ignore
        }
      }
    };
  }, [intervalMs, enabled, triggerOnInitial, idleTimeoutMs]);
}

export default useDataVersionSync;
