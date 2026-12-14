'use client';

import { useState, useEffect } from 'react';
import { getLogger } from '../lib/logger-browser';

export function useLocalStorage<T>(
  key: string,
  initialValue: T
): [T, (value: T | ((val: T) => T)) => void] {
  // Get from local storage then parse stored json or return initialValue
  const readValue = (): T => {
    // Prevent build errors
    if (typeof window === 'undefined') {
      return initialValue;
    }

    try {
      const item = window.localStorage.getItem(key);
      return item ? JSON.parse(item) : initialValue;
    } catch (error) {
      getLogger().warn('error_reading_local_storage_key', { key, error: error instanceof Error ? error.message : 'unknown' });
      return initialValue;
    }
  };

  const [storedValue, setStoredValue] = useState<T>(readValue);

  // Return a wrapped version of useState's setter function that ...
  // ... persists the new value to localStorage.
  const setValue = (value: T | ((val: T) => T)) => {
    try {
      // Allow value to be a function so we have same API as useState
      const valueToStore =
        value instanceof Function ? value(storedValue) : value;
      // Save state
      setStoredValue(valueToStore);
      // Save to local storage
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(key, JSON.stringify(valueToStore));
      }
    } catch (error) {
      getLogger().warn('error_setting_local_storage_key', { key, error: error instanceof Error ? error.message : 'unknown' });
    }
  };

  useEffect(() => {
    const handleStorageChange = () => {
      try {
        setStoredValue(readValue());
      } catch (error) {
        getLogger().warn('error_reading_local_storage_key', { key, error: error instanceof Error ? error.message : 'unknown' });
      }
    };

    // this only works for other documents, not the current one
    window.addEventListener('storage', handleStorageChange);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return [storedValue, setValue];
}